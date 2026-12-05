import type { NoteRevision, RevisionCapableVaultStorage, VaultStorage } from "@/types/vault";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeKeyId,
} from "./note-envelope";
import type { UnlockedVaultSession } from "./vault-session";

export function getUnderlyingVaultStorage(storage: VaultStorage): VaultStorage {
  const withUnderlying = storage as VaultStorage & {
    getUnderlyingStorage?: () => VaultStorage;
  };
  return withUnderlying.getUnderlyingStorage?.() ?? storage;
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

/** Persist ciphertext without the EncryptedVaultStorage decorator (rotation / revert). */
export async function writeRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
  blob: string,
): Promise<void> {
  await getUnderlyingVaultStorage(storage).write(userId, path, blob);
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
  const revisions = await listRawRevisionBlobs(params.storage, params.userId);
  let count = 0;
  for (const revision of revisions) {
    const { revisionId, path, markdown } = revision;
    if (!markdown || !isEncryptedNoteEnvelope(markdown)) continue;

    const envelopeKeyId = peekEnvelopeKeyId(markdown);
    if (envelopeKeyId === params.newSession.keyId) {
      continue;
    }

    const plaintext =
      envelopeKeyId === params.oldKeyId
        ? await decryptNoteContent({
            vaultKey: params.oldVaultKey,
            expectedKeyId: params.oldKeyId,
            userId: params.userId,
            path,
            envelope: markdown,
          })
        : await decryptNoteContentWithKeyRing({
            keyRing: params.newSession.decryptKeyRing,
            userId: params.userId,
            path,
            envelope: markdown,
          });

    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await writeRawRevisionMarkdown(params.storage, params.userId, revisionId, envelope);
    count += 1;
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
  let count = 0;
  for (const path of params.paths) {
    const raw = await readRawVaultBlob(params.storage, params.userId, path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) continue;

    const envelopeKeyId = peekEnvelopeKeyId(raw);
    if (envelopeKeyId === params.newSession.keyId) {
      continue;
    }

    const plaintext =
      envelopeKeyId === params.oldKeyId
        ? await decryptNoteContent({
            vaultKey: params.oldVaultKey,
            expectedKeyId: params.oldKeyId,
            userId: params.userId,
            path,
            envelope: raw,
          })
        : await decryptNoteContentWithKeyRing({
            keyRing: params.newSession.decryptKeyRing,
            userId: params.userId,
            path,
            envelope: raw,
          });

    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await writeRawVaultBlob(params.storage, params.userId, path, envelope);
    count += 1;
  }
  count += await reencryptAllRevisionEnvelopesForNewKey({
    storage: params.storage,
    userId: params.userId,
    oldVaultKey: params.oldVaultKey,
    oldKeyId: params.oldKeyId,
    newSession: params.newSession,
  });
  return count;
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
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.previousVaultKey,
      keyId: params.previousKeyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await writeRawVaultBlob(params.storage, params.userId, path, envelope);
    count += 1;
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
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.previousVaultKey,
      keyId: params.previousKeyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await writeRawRevisionMarkdown(params.storage, params.userId, revisionId, envelope);
    count += 1;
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