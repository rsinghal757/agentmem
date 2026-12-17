import type { NoteRevision, RevisionCapableVaultStorage, VaultStorage } from "@/types/vault";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
  peekEnvelopeKeyId,
} from "./note-envelope";
import type { UnlockedVaultSession } from "./vault-session";
import { withVaultKeyMutationLock } from "./vault-crypto-setup-lock";
import { runVaultEnvelopeMigrationBarrier } from "./vault-rotation-cancel-coordinator";
import {
  compareAndSetRawNoteAndRevision,
  compareAndSetRawRevisionMarkdown,
  compareAndSetRawVaultBlob,
} from "./vault-raw-blob-cas";
import { unwrapVaultStorageChain } from "@/lib/vault/vault-storage-unwrap";

export function getUnderlyingVaultStorage(storage: VaultStorage): VaultStorage {
  return unwrapVaultStorageChain(storage);
}

async function resolveHeadBinding(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<{ noteId: string; revisionId: string }> {
  const inner = getUnderlyingVaultStorage(storage);
  if (isRevisionCapableStorage(inner)) {
    const head = await inner.getNoteHead(userId, path);
    if (head) {
      return { noteId: head.noteId, revisionId: head.currentRevisionId ?? "" };
    }
  }
  return { noteId: "", revisionId: "" };
}

export async function readRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<string | null> {
  const underlying = getUnderlyingVaultStorage(storage);
  const inner = underlying as VaultStorage & {
    readCiphertext?: (uid: string, p: string) => Promise<string | null>;
  };
  if (typeof inner.readCiphertext === "function") {
    return inner.readCiphertext(userId, path);
  }
  return underlying.read(userId, path);
}

/** Persist ciphertext without the EncryptedVaultStorage decorator (tests / legacy). */
export async function writeRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
  blob: string,
): Promise<void> {
  const inner = getUnderlyingVaultStorage(storage) as VaultStorage & {
    patchNoteContentAtPath?: (userId: string, path: string, content: string) => Promise<void>;
  };
  if (typeof inner.patchNoteContentAtPath === "function") {
    await inner.patchNoteContentAtPath(userId, path, blob);
    return;
  }
  await inner.write(userId, path, blob);
}

let afterMigrateDecryptHookForTests:
  | ((ctx: { path: string; revisionId?: string }) => void | Promise<void>)
  | null = null;

let beforePlaintextHeadSealCasHookForTests:
  | ((ctx: { path: string }) => void | Promise<void>)
  | null = null;

export function setAfterMigrateDecryptHookForTests(
  hook: ((ctx: { path: string; revisionId?: string }) => void | Promise<void>) | null,
): void {
  afterMigrateDecryptHookForTests = hook;
}

export function setBeforePlaintextHeadSealCasHookForTests(
  hook: ((ctx: { path: string }) => void | Promise<void>) | null,
): void {
  beforePlaintextHeadSealCasHookForTests = hook;
}

type MigrateEnvelopeOutcome = "written" | "noop" | "retry";

async function migrateHeadEnvelopeForNewKey(params: {
  storage: VaultStorage;
  userId: string;
  path: string;
  oldVaultKey: Uint8Array;
  oldKeyId: string;
  newSession: UnlockedVaultSession;
}): Promise<MigrateEnvelopeOutcome> {
  const raw = await readRawVaultBlob(params.storage, params.userId, params.path);
  if (!raw || !isEncryptedNoteEnvelope(raw)) {
    return "noop";
  }
  const envelopeKeyId = peekEnvelopeKeyId(raw);
  if (envelopeKeyId === params.newSession.keyId) {
    return "noop";
  }
  const snapshotBlob = raw;
  const headBinding = await resolveHeadBinding(params.storage, params.userId, params.path);
  let plaintext: string;
  try {
    plaintext =
      envelopeKeyId === params.oldKeyId
        ? await decryptNoteContent({
            vaultKey: params.oldVaultKey,
            expectedKeyId: params.oldKeyId,
            userId: params.userId,
            path: params.path,
            envelope: raw,
            noteId: headBinding.noteId,
            revisionId: headBinding.revisionId,
          })
        : await decryptNoteContentWithKeyRing({
            keyRing: params.newSession.decryptKeyRing,
            userId: params.userId,
            path: params.path,
            envelope: raw,
            noteId: headBinding.noteId,
            revisionId: headBinding.revisionId,
          });
  } catch {
    return "noop";
  }
  if (afterMigrateDecryptHookForTests) {
    await afterMigrateDecryptHookForTests({ path: params.path });
  }
  const binding = await resolveHeadBinding(params.storage, params.userId, params.path);
  const envelope = await encryptNoteContent({
    vaultKey: params.newSession.vaultKey,
    keyId: params.newSession.keyId,
    userId: params.userId,
    path: params.path,
    plaintext,
    noteId: binding.noteId,
    revisionId: binding.revisionId,
  });
  const outcome = await compareAndSetRawVaultBlob(
    params.storage,
    params.userId,
    params.path,
    snapshotBlob,
    envelope,
  );
  if (outcome === "written") {
    return "written";
  }
  if (outcome === "conflict") {
    const again = await readRawVaultBlob(params.storage, params.userId, params.path);
    if (again && isEncryptedNoteEnvelope(again) && peekEnvelopeKeyId(again) === params.oldKeyId) {
      return "retry";
    }
    return "noop";
  }
  return "noop";
}

async function migrateRevisionEnvelopeForNewKey(params: {
  storage: VaultStorage;
  userId: string;
  revisionId: string;
  noteId: string;
  path: string;
  markdown: string;
  oldVaultKey: Uint8Array;
  oldKeyId: string;
  newSession: UnlockedVaultSession;
}): Promise<MigrateEnvelopeOutcome> {
  const envelopeKeyId = peekEnvelopeKeyId(params.markdown);
  if (envelopeKeyId === params.newSession.keyId) {
    return "noop";
  }
  const snapshot = params.markdown;
  let plaintext: string;
  try {
    plaintext =
      envelopeKeyId === params.oldKeyId
        ? await decryptNoteContent({
            vaultKey: params.oldVaultKey,
            expectedKeyId: params.oldKeyId,
            userId: params.userId,
            path: params.path,
            envelope: params.markdown,
            noteId: params.noteId,
            revisionId: params.revisionId,
          })
        : await decryptNoteContentWithKeyRing({
            keyRing: params.newSession.decryptKeyRing,
            userId: params.userId,
            path: params.path,
            envelope: params.markdown,
            noteId: params.noteId,
            revisionId: params.revisionId,
          });
  } catch {
    return "noop";
  }
  if (afterMigrateDecryptHookForTests) {
    await afterMigrateDecryptHookForTests({
      path: params.path,
      revisionId: params.revisionId,
    });
  }
  const envelope = await encryptNoteContent({
    vaultKey: params.newSession.vaultKey,
    keyId: params.newSession.keyId,
    userId: params.userId,
    path: params.path,
    plaintext,
    noteId: params.noteId,
    revisionId: params.revisionId,
  });
  const outcome = await compareAndSetRawRevisionMarkdown(
    params.storage,
    params.userId,
    params.revisionId,
    snapshot,
    envelope,
  );
  if (outcome === "written") {
    return "written";
  }
  if (outcome === "conflict") {
    return "retry";
  }
  return "noop";
}

type RawRevisionStorage = {
  listAllRevisionsForUser?: (userId: string) => Promise<NoteRevision[]>;
  patchRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    markdown: string,
  ) => Promise<void>;
};

async function listRawRevisionBlobs(
  storage: VaultStorage,
  userId: string,
): Promise<NoteRevision[]> {
  const inner = getUnderlyingVaultStorage(storage) as RawRevisionStorage;
  if (typeof inner.listAllRevisionsForUser === "function") {
    return inner.listAllRevisionsForUser(userId);
  }
  if (!isRevisionCapableStorage(inner as VaultStorage)) {
    return [];
  }
  const capable = inner as RevisionCapableVaultStorage;
  const heads = await capable.listNoteHeads(userId);
  const revisions: NoteRevision[] = [];
  for (const head of heads) {
    revisions.push(...(await capable.listRevisions(userId, head.noteId)));
  }
  return revisions;
}

async function writeRawRevisionMarkdown(
  storage: VaultStorage,
  userId: string,
  revisionId: string,
  markdown: string,
): Promise<void> {
  const inner = getUnderlyingVaultStorage(storage) as RawRevisionStorage;
  if (typeof inner.patchRevisionMarkdown === "function") {
    await inner.patchRevisionMarkdown(userId, revisionId, markdown);
    return;
  }
  throw new Error("underlying_storage_no_revision_patch");
}

export async function reencryptAllRevisionEnvelopesForNewKey(params: {
  storage: VaultStorage;
  userId: string;
  oldVaultKey: Uint8Array;
  oldKeyId: string;
  newSession: UnlockedVaultSession;
}): Promise<number> {
  let count = 0;
  for (let round = 0; round < 12; round += 1) {
    const revisions = await listRawRevisionBlobs(params.storage, params.userId);
    let retries = 0;
    for (const revision of revisions) {
      const { revisionId, path, markdown } = revision;
      if (!markdown || !isEncryptedNoteEnvelope(markdown)) continue;
      const result = await migrateRevisionEnvelopeForNewKey({
        storage: params.storage,
        userId: params.userId,
        revisionId,
        noteId: revision.noteId,
        path,
        markdown,
        oldVaultKey: params.oldVaultKey,
        oldKeyId: params.oldKeyId,
        newSession: params.newSession,
      });
      if (result === "written") count += 1;
      if (result === "retry") retries += 1;
    }
    if (retries === 0) break;
  }
  return count;
}

export async function reencryptAllEnvelopesForNewKey(params: {
  storage: VaultStorage;
  userId: string;
  paths: string[];
  oldVaultKey: Uint8Array;
  oldKeyId: string;
  newSession: UnlockedVaultSession;
}): Promise<number> {
  return runVaultEnvelopeMigrationBarrier(() =>
    withVaultKeyMutationLock(async () => {
      let count = 0;
      let queue = [...params.paths];
      for (let round = 0; round < 12 && queue.length > 0; round += 1) {
        const retry: string[] = [];
        for (const path of queue) {
          const result = await migrateHeadEnvelopeForNewKey({
            storage: params.storage,
            userId: params.userId,
            path,
            oldVaultKey: params.oldVaultKey,
            oldKeyId: params.oldKeyId,
            newSession: params.newSession,
          });
          if (result === "written") count += 1;
          if (result === "retry") retry.push(path);
        }
        queue = retry;
      }
      count += await reencryptAllRevisionEnvelopesForNewKey({
        storage: params.storage,
        userId: params.userId,
        oldVaultKey: params.oldVaultKey,
        oldKeyId: params.oldKeyId,
        newSession: params.newSession,
      });
      return count;
    }),
  );
}

/** Roll envelopes from a pending rotation key back to the active key (cancel rotation). */
export async function revertEnvelopesToPreviousKey(params: {
  storage: VaultStorage;
  userId: string;
  paths: string[];
  previousKeyId: string;
  pendingKeyId: string;
  previousVaultKey: Uint8Array;
  pendingVaultKey: Uint8Array;
}): Promise<number> {
  let count = 0;
  for (const path of params.paths) {
    const raw = await readRawVaultBlob(params.storage, params.userId, path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) continue;
    if (peekEnvelopeKeyId(raw) !== params.pendingKeyId) continue;

    const headBinding = await resolveHeadBinding(params.storage, params.userId, path);
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: [
        {
          keyId: params.pendingKeyId,
          vaultKey: params.pendingVaultKey,
        },
      ],
      userId: params.userId,
      path,
      envelope: raw,
      noteId: headBinding.noteId,
      revisionId: headBinding.revisionId,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.previousVaultKey,
      keyId: params.previousKeyId,
      userId: params.userId,
      path,
      plaintext,
      noteId: headBinding.noteId,
      revisionId: headBinding.revisionId,
    });
    const snapshotBlob = raw;
    const outcome = await compareAndSetRawVaultBlob(
      params.storage,
      params.userId,
      path,
      snapshotBlob,
      envelope,
    );
    if (outcome === "written") count += 1;
  }

  const revisions = await listRawRevisionBlobs(params.storage, params.userId);
  for (const revision of revisions) {
    const { revisionId, path, markdown } = revision;
    if (!markdown || !isEncryptedNoteEnvelope(markdown)) continue;
    if (peekEnvelopeKeyId(markdown) !== params.pendingKeyId) continue;

    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: [{ keyId: params.pendingKeyId, vaultKey: params.pendingVaultKey }],
      userId: params.userId,
      path,
      envelope: markdown,
      noteId: revision.noteId,
      revisionId,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.previousVaultKey,
      keyId: params.previousKeyId,
      userId: params.userId,
      path,
      plaintext,
      noteId: revision.noteId,
      revisionId,
    });
    const outcome = await compareAndSetRawRevisionMarkdown(
      params.storage,
      params.userId,
      revisionId,
      markdown,
      envelope,
    );
    if (outcome === "written") count += 1;
  }

  return count;
}

export async function countEnvelopesWithKeyId(
  storage: VaultStorage,
  userId: string,
  keyId: string,
): Promise<number> {
  let count = 0;
  const paths = await getUnderlyingVaultStorage(storage).list(userId, "", true);
  for (const path of paths) {
    const raw = await readRawVaultBlob(storage, userId, path);
    if (raw && isEncryptedNoteEnvelope(raw) && peekEnvelopeKeyId(raw) === keyId) {
      count += 1;
    }
  }
  const revisions = await listRawRevisionBlobs(storage, userId);
  for (const revision of revisions) {
    const markdown = revision.markdown;
    if (
      markdown &&
      isEncryptedNoteEnvelope(markdown) &&
      peekEnvelopeKeyId(markdown) === keyId
    ) {
      count += 1;
    }
  }
  return count;
}

export async function assertNoEnvelopesReferenceKeyId(
  storage: VaultStorage,
  userId: string,
  keyId: string,
): Promise<void> {
  const remaining = await countEnvelopesWithKeyId(storage, userId, keyId);
  if (remaining > 0) {
    throw new Error(`vault_wrap_still_referenced:${keyId}:${remaining}`);
  }
}

let beforeRevertRoundHookForTests: (() => void | Promise<void>) | null = null;

export function setBeforeRevertRoundHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeRevertRoundHookForTests = hook;
}

/** Revert every pending-key envelope to the active key (repeat until stable). */
export async function revertAllPendingKeyEnvelopes(params: {
  storage: VaultStorage;
  userId: string;
  previousKeyId: string;
  pendingKeyId: string;
  previousVaultKey: Uint8Array;
  pendingVaultKey: Uint8Array;
}): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    if (beforeRevertRoundHookForTests) {
      await beforeRevertRoundHookForTests();
    }
    const paths = await getUnderlyingVaultStorage(params.storage).list(params.userId, "", true);
    const reverted = await revertEnvelopesToPreviousKey({
      storage: params.storage,
      userId: params.userId,
      paths,
      previousKeyId: params.previousKeyId,
      pendingKeyId: params.pendingKeyId,
      previousVaultKey: params.previousVaultKey,
      pendingVaultKey: params.pendingVaultKey,
    });
    if (reverted === 0) {
      break;
    }
  }
  await assertNoEnvelopesReferenceKeyId(params.storage, params.userId, params.pendingKeyId);
}

export type UnencryptedAtRestCounts = {
  heads: number;
  revisions: number;
  total: number;
};

export async function countUnencryptedAtRest(
  storage: VaultStorage,
  userId: string,
): Promise<UnencryptedAtRestCounts> {
  let heads = 0;
  let revisions = 0;
  const paths = await getUnderlyingVaultStorage(storage).list(userId, "", true);
  for (const path of paths) {
    const raw = await readRawVaultBlob(storage, userId, path);
    if (raw !== null && !isEncryptedNoteEnvelope(raw)) {
      heads += 1;
    }
  }
  const revisionRows = await listRawRevisionBlobs(storage, userId);
  for (const revision of revisionRows) {
    if (revision.markdown !== null && !isEncryptedNoteEnvelope(revision.markdown)) {
      revisions += 1;
    }
  }
  return { heads, revisions, total: heads + revisions };
}

type SealPlaintextOutcome = "encrypted" | "skipped" | "conflict" | "error";

async function sealPlaintextHead(params: {
  storage: VaultStorage;
  userId: string;
  path: string;
  session: UnlockedVaultSession;
}): Promise<SealPlaintextOutcome> {
  const raw = await readRawVaultBlob(params.storage, params.userId, params.path);
  if (raw === null) return "skipped";
  if (isEncryptedNoteEnvelope(raw)) return "skipped";
  const snapshot = raw;
  const binding = await resolveHeadBinding(params.storage, params.userId, params.path);
  try {
    if (beforePlaintextHeadSealCasHookForTests) {
      await beforePlaintextHeadSealCasHookForTests({ path: params.path });
    }
    const envelope = await encryptNoteContent({
      vaultKey: params.session.vaultKey,
      keyId: params.session.keyId,
      userId: params.userId,
      path: normalizeVaultPath(params.path),
      plaintext: raw,
      noteId: binding.noteId,
      revisionId: binding.revisionId,
    });
    const outcome = await compareAndSetRawVaultBlob(
      params.storage,
      params.userId,
      params.path,
      snapshot,
      envelope,
    );
    if (outcome === "written") return "encrypted";
    if (outcome === "conflict") return "conflict";
    return "skipped";
  } catch {
    return "error";
  }
}

async function sealPlaintextRevision(params: {
  storage: VaultStorage;
  userId: string;
  revision: NoteRevision;
  session: UnlockedVaultSession;
}): Promise<SealPlaintextOutcome> {
  const { revisionId, path, markdown, noteId } = params.revision;
  if (markdown === null || isEncryptedNoteEnvelope(markdown)) return "skipped";
  const snapshot = markdown;
  try {
    const envelope = await encryptNoteContent({
      vaultKey: params.session.vaultKey,
      keyId: params.session.keyId,
      userId: params.userId,
      path: normalizeVaultPath(path),
      plaintext: markdown,
      noteId,
      revisionId,
    });
    const outcome = await compareAndSetRawRevisionMarkdown(
      params.storage,
      params.userId,
      revisionId,
      snapshot,
      envelope,
    );
    if (outcome === "written") return "encrypted";
    if (outcome === "conflict") return "conflict";
    return "skipped";
  } catch {
    return "error";
  }
}

export type EncryptExistingVaultProgress = {
  encrypted: number;
  skipped: number;
  errors: number;
  conflicts: number;
  total: number;
  /** Present when local + hosted sealing runs in one pass. */
  local?: EncryptExistingVaultProgress;
  hosted?: EncryptExistingVaultProgress;
};

export type EncryptExistingVaultAtRestParams = {
  storage: VaultStorage;
  userId: string;
  session: UnlockedVaultSession;
  onProgress?: (progress: EncryptExistingVaultProgress) => void;
};

/** Idempotent, resumable seal of legacy plaintext note heads and revision history. */
export async function encryptExistingPlaintextAtRest(
  params: EncryptExistingVaultAtRestParams,
): Promise<EncryptExistingVaultProgress> {
  const totals = await countUnencryptedAtRest(params.storage, params.userId);
  const progress: EncryptExistingVaultProgress = {
    encrypted: 0,
    skipped: 0,
    errors: 0,
    conflicts: 0,
    total: totals.total,
  };
  const report = () => params.onProgress?.({ ...progress });

  return runVaultEnvelopeMigrationBarrier(() =>
    withVaultKeyMutationLock(async () => {
      const paths = await getUnderlyingVaultStorage(params.storage).list(
        params.userId,
        "",
        true,
      );
      for (let round = 0; round < 12; round += 1) {
        let retries = 0;
        for (const path of paths) {
          const outcome = await sealPlaintextHead({
            storage: params.storage,
            userId: params.userId,
            path,
            session: params.session,
          });
          if (outcome === "encrypted") progress.encrypted += 1;
          else if (outcome === "conflict") {
            progress.conflicts += 1;
            retries += 1;
          } else if (outcome === "error") progress.errors += 1;
          report();
        }
        if (retries === 0) break;
      }

      for (let round = 0; round < 12; round += 1) {
        const revisions = await listRawRevisionBlobs(params.storage, params.userId);
        let retries = 0;
        for (const revision of revisions) {
          const outcome = await sealPlaintextRevision({
            storage: params.storage,
            userId: params.userId,
            revision,
            session: params.session,
          });
          if (outcome === "encrypted") progress.encrypted += 1;
          else if (outcome === "conflict") {
            progress.conflicts += 1;
            retries += 1;
          } else if (outcome === "error") progress.errors += 1;
          report();
        }
        if (retries === 0) break;
      }

      const after = await countUnencryptedAtRest(params.storage, params.userId);
      progress.skipped =
        totals.total - progress.encrypted - progress.errors - after.total;
      report();
      return progress;
    }),
  );
}

/** Server DB helper: delete revision rows whose markdown is still plaintext (hosted purge). */
export async function purgePlaintextRevisionsOnStorage(
  storage: VaultStorage,
  userId: string,
): Promise<number> {
  const inner = getUnderlyingVaultStorage(storage) as VaultStorage & {
    purgePlaintextRevisionsForUser?: (userId: string) => Promise<number>;
  };
  if (typeof inner.purgePlaintextRevisionsForUser !== "function") {
    return 0;
  }
  return inner.purgePlaintextRevisionsForUser(userId);
}

export type V1EnvelopeAtRestCounts = {
  heads: number;
  revisions: number;
  total: number;
};

/** Count leftover v1 envelopes (heads + revision history). */
export async function countV1EnvelopesAtRest(
  storage: VaultStorage,
  userId: string,
): Promise<V1EnvelopeAtRestCounts> {
  let heads = 0;
  let revisions = 0;
  const paths = await getUnderlyingVaultStorage(storage).list(userId, "", true);
  for (const path of paths) {
    const raw = await readRawVaultBlob(storage, userId, path);
    if (raw !== null && peekEnvelopeCipherVersion(raw) === 1) {
      heads += 1;
    }
  }
  const revisionRows = await listRawRevisionBlobs(storage, userId);
  for (const revision of revisionRows) {
    if (revision.markdown !== null && peekEnvelopeCipherVersion(revision.markdown) === 1) {
      revisions += 1;
    }
  }
  return { heads, revisions, total: heads + revisions };
}

export type UpgradeV1ToV2Progress = {
  upgraded: number;
  skipped: number;
  errors: number;
  conflicts: number;
  remainingV1: number;
  /**
   * True when every note head + revision envelope is v2 (data plane done).
   * Schema/metadata flip may still be pending.
   */
  dataComplete: boolean;
  /**
   * True after dataComplete and the vault encryption schema marker has been
   * flipped to v2 (or no marker was requested).
   */
  complete: boolean;
};

export type UpgradeV1EnvelopesToV2Params = {
  storage: VaultStorage;
  userId: string;
  session: UnlockedVaultSession;
  onProgress?: (progress: UpgradeV1ToV2Progress) => void;
  /**
   * Optional vault encryption metadata/version flip. Invoked only after every
   * note+revision envelope is already v2. Must be idempotent. Interrupted
   * reseals that stop before this runs remain recoverable: a retry re-scans,
   * skips already-v2 rows, then flips.
   */
  flipEncryptionSchemaToV2?: () => Promise<void> | void;
  /** Test hook: throw/abort after N successful upgrades (simulates mid-flight crash). */
  interruptAfterUpgradesForTests?: number;
};

type UpgradeOutcome = "upgraded" | "skipped" | "conflict" | "error";

let beforeV1HeadUpgradeHookForTests:
  | ((ctx: { path: string }) => void | Promise<void>)
  | null = null;
let beforeV1RevisionUpgradeHookForTests:
  | ((ctx: { revisionId: string }) => void | Promise<void>)
  | null = null;
let beforeSchemaFlipHookForTests: (() => void | Promise<void>) | null = null;

export function setBeforeV1HeadUpgradeHookForTests(
  hook: ((ctx: { path: string }) => void | Promise<void>) | null,
): void {
  beforeV1HeadUpgradeHookForTests = hook;
}

export function setBeforeV1RevisionUpgradeHookForTests(
  hook: ((ctx: { revisionId: string }) => void | Promise<void>) | null,
): void {
  beforeV1RevisionUpgradeHookForTests = hook;
}

export function setBeforeSchemaFlipHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeSchemaFlipHookForTests = hook;
}

export function resetV1UpgradeHooksForTests(): void {
  beforeV1HeadUpgradeHookForTests = null;
  beforeV1RevisionUpgradeHookForTests = null;
  beforeSchemaFlipHookForTests = null;
}

async function readRevisionMarkdown(
  storage: VaultStorage,
  userId: string,
  revisionId: string,
): Promise<string | null> {
  const inner = getUnderlyingVaultStorage(storage);
  if (!isRevisionCapableStorage(inner)) return null;
  const revision = await inner.getRevision(userId, revisionId);
  return revision?.markdown ?? null;
}

async function upgradeV1HeadEnvelope(params: {
  storage: VaultStorage;
  userId: string;
  path: string;
  session: UnlockedVaultSession;
}): Promise<UpgradeOutcome> {
  const raw = await readRawVaultBlob(params.storage, params.userId, params.path);
  if (raw === null) return "skipped";
  const version = peekEnvelopeCipherVersion(raw);
  if (version === 2) return "skipped";
  if (version !== 1) return "skipped";

  const snapshot = raw;
  const binding = await resolveHeadBinding(params.storage, params.userId, params.path);
  if (!binding.noteId || !binding.revisionId) return "error";

  if (beforeV1HeadUpgradeHookForTests) {
    await beforeV1HeadUpgradeHookForTests({ path: params.path });
  }

  try {
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: params.session.decryptKeyRing,
      userId: params.userId,
      path: normalizeVaultPath(params.path),
      envelope: snapshot,
    });
    const envelopeV2 = await encryptNoteContent({
      vaultKey: params.session.vaultKey,
      keyId: params.session.keyId,
      userId: params.userId,
      path: normalizeVaultPath(params.path),
      plaintext,
      noteId: binding.noteId,
      revisionId: binding.revisionId,
    });
    if (peekEnvelopeCipherVersion(envelopeV2) !== 2) return "error";

    const tipMarkdown = await readRevisionMarkdown(
      params.storage,
      params.userId,
      binding.revisionId,
    );

    // Asymmetric heal: tip revision already v2 from an interrupted sequential
    // reseal — CAS the note head only onto that live v2 (or freshly sealed v2).
    // Refuse when the live head has moved on to a newer revision so we never
    // overwrite a newer note with stale tip ciphertext.
    if (tipMarkdown && peekEnvelopeCipherVersion(tipMarkdown) === 2) {
      const liveBinding = await resolveHeadBinding(
        params.storage,
        params.userId,
        params.path,
      );
      if (liveBinding.revisionId !== binding.revisionId) {
        return "conflict";
      }
      const noteOutcome = await compareAndSetRawVaultBlob(
        params.storage,
        params.userId,
        params.path,
        snapshot,
        tipMarkdown,
      );
      if (noteOutcome === "written") return "upgraded";
      const after = await readRawVaultBlob(params.storage, params.userId, params.path);
      if (after && peekEnvelopeCipherVersion(after) === 2) return "skipped";
      if (noteOutcome === "conflict") return "conflict";
      return "error";
    }

    // Matching v1 placeholder on note + tip revision → atomic dual CAS.
    if (tipMarkdown === snapshot) {
      const dual = await compareAndSetRawNoteAndRevision(
        params.storage,
        params.userId,
        params.path,
        binding.revisionId,
        snapshot,
        envelopeV2,
      );
      if (dual.status === "written") return "upgraded";
      const after = await readRawVaultBlob(params.storage, params.userId, params.path);
      if (after && peekEnvelopeCipherVersion(after) === 2) return "skipped";
      if (dual.status === "conflict") return "conflict";
      return "error";
    }

    // Head v1 with a divergent tip — upgrade the note head only; revision pass
    // will seal historical / divergent tip rows independently.
    const noteOutcome = await compareAndSetRawVaultBlob(
      params.storage,
      params.userId,
      params.path,
      snapshot,
      envelopeV2,
    );
    if (noteOutcome === "written") return "upgraded";
    const after = await readRawVaultBlob(params.storage, params.userId, params.path);
    if (after && peekEnvelopeCipherVersion(after) === 2) return "skipped";
    if (noteOutcome === "conflict") return "conflict";
    return "error";
  } catch {
    return "error";
  }
}

async function upgradeV1RevisionEnvelope(params: {
  storage: VaultStorage;
  userId: string;
  revision: NoteRevision;
  session: UnlockedVaultSession;
}): Promise<UpgradeOutcome> {
  const { revisionId, path, markdown, noteId } = params.revision;
  if (markdown === null) return "skipped";
  const version = peekEnvelopeCipherVersion(markdown);
  if (version === 2) return "skipped";
  if (version !== 1) return "skipped";

  const snapshot = markdown;
  if (beforeV1RevisionUpgradeHookForTests) {
    await beforeV1RevisionUpgradeHookForTests({ revisionId });
  }
  try {
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: params.session.decryptKeyRing,
      userId: params.userId,
      path: normalizeVaultPath(path),
      envelope: snapshot,
    });
    const envelopeV2 = await encryptNoteContent({
      vaultKey: params.session.vaultKey,
      keyId: params.session.keyId,
      userId: params.userId,
      path: normalizeVaultPath(path),
      plaintext,
      noteId,
      revisionId,
    });
    if (peekEnvelopeCipherVersion(envelopeV2) !== 2) return "error";

    const outcome = await compareAndSetRawRevisionMarkdown(
      params.storage,
      params.userId,
      revisionId,
      snapshot,
      envelopeV2,
    );
    if (outcome === "written") return "upgraded";
    const after = await listRawRevisionBlobs(params.storage, params.userId);
    const live = after.find((row) => row.revisionId === revisionId)?.markdown ?? null;
    if (live && peekEnvelopeCipherVersion(live) === 2) return "skipped";
    if (outcome === "conflict") return "conflict";
    return "error";
  } catch {
    return "error";
  }
}

/**
 * Idempotent, resumable upgrade of leftover v1 note/revision envelopes to v2.
 *
 * Recovers cleanly from mid-flight interruption at any stage:
 * - partial notes upgraded
 * - partial revisions upgraded
 * - all data v2 but schema/metadata flip not yet applied
 * - concurrent/retried calls (already-v2 rows are skipped; never double-encrypt)
 */
export async function upgradeV1EnvelopesToV2(
  params: UpgradeV1EnvelopesToV2Params,
): Promise<UpgradeV1ToV2Progress> {
  const totals = await countV1EnvelopesAtRest(params.storage, params.userId);
  const progress: UpgradeV1ToV2Progress = {
    upgraded: 0,
    skipped: 0,
    errors: 0,
    conflicts: 0,
    remainingV1: totals.total,
    dataComplete: totals.total === 0,
    complete: false,
  };
  const report = () => params.onProgress?.({ ...progress });
  let upgradesThisRun = 0;
  const interruptAfter = params.interruptAfterUpgradesForTests;

  return runVaultEnvelopeMigrationBarrier(() =>
    withVaultKeyMutationLock(async () => {
      const paths = await getUnderlyingVaultStorage(params.storage).list(
        params.userId,
        "",
        true,
      );

      for (let round = 0; round < 12; round += 1) {
        let retries = 0;
        for (const path of paths) {
          if (interruptAfter != null && upgradesThisRun >= interruptAfter) {
            progress.remainingV1 = (
              await countV1EnvelopesAtRest(params.storage, params.userId)
            ).total;
            progress.dataComplete = progress.remainingV1 === 0;
            report();
            return progress;
          }
          const outcome = await upgradeV1HeadEnvelope({
            storage: params.storage,
            userId: params.userId,
            path,
            session: params.session,
          });
          if (outcome === "upgraded") {
            progress.upgraded += 1;
            upgradesThisRun += 1;
          } else if (outcome === "skipped") progress.skipped += 1;
          else if (outcome === "conflict") {
            progress.conflicts += 1;
            retries += 1;
          } else if (outcome === "error") progress.errors += 1;
          report();
        }
        if (retries === 0) break;
      }

      for (let round = 0; round < 12; round += 1) {
        const revisions = await listRawRevisionBlobs(params.storage, params.userId);
        let retries = 0;
        for (const revision of revisions) {
          if (interruptAfter != null && upgradesThisRun >= interruptAfter) {
            progress.remainingV1 = (
              await countV1EnvelopesAtRest(params.storage, params.userId)
            ).total;
            progress.dataComplete = progress.remainingV1 === 0;
            report();
            return progress;
          }
          const outcome = await upgradeV1RevisionEnvelope({
            storage: params.storage,
            userId: params.userId,
            revision,
            session: params.session,
          });
          if (outcome === "upgraded") {
            progress.upgraded += 1;
            upgradesThisRun += 1;
          } else if (outcome === "skipped") progress.skipped += 1;
          else if (outcome === "conflict") {
            progress.conflicts += 1;
            retries += 1;
          } else if (outcome === "error") progress.errors += 1;
          report();
        }
        if (retries === 0) break;
      }

      const after = await countV1EnvelopesAtRest(params.storage, params.userId);
      progress.remainingV1 = after.total;
      progress.dataComplete = after.total === 0;
      report();

      // Never mark complete while V1 remains or this pass recorded integrity errors.
      if (progress.dataComplete && progress.errors === 0) {
        if (beforeSchemaFlipHookForTests) {
          await beforeSchemaFlipHookForTests();
        }
        if (params.flipEncryptionSchemaToV2) {
          await params.flipEncryptionSchemaToV2();
        }
        progress.complete = true;
        report();
      }

      return progress;
    }),
  );
}