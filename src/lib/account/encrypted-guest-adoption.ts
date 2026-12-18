/**
 * Consent-based adoption of a local-guest vault into a Clerk user across all
 * guest/destination encryption combinations:
 *
 * 1. plaintext → plaintext: copy without clobbering (caller uses plain adopt)
 * 2. plaintext → encrypted: unlock destination; seal every imported note under dest AAD
 * 3. encrypted → plaintext: unlock guest; seal existing dest plaintext BEFORE enabling
 *    encryption on dest; decrypt guest notes and reseal under dest key/AAD
 * 4. encrypted → encrypted: distinct source + destination passphrases; decrypt under
 *    guest key, reseal under dest key/AAD
 *
 * Before finalizing, verifies raw IndexedDB (ciphertext envelope + dest AAD).
 * Imports use atomic create-only writes. Rollback is identity/revision/content CAS —
 * never deletes or overwrites notes another writer has since modified. Unchanged
 * create-only imports are expunged (head + revision history removed) so ciphertext
 * tombstones cannot falsely retain the destination wrap. On failure: decide
 * retain-vs-disable before restoring sealed snapshots; on every retain-key exit
 * (pre-restore or post-restore), scan all heads/revisions and CAS-reseal any
 * plaintext under the retained key (or emit `plaintext_reseal_failed`) — never
 * leave plaintext while encryption stays enabled, and never remove a key that
 * surviving ciphertext needs; leave guest intact.
 *
 * Before declaring success, scan every destination head and every revision
 * (`listAllRevisionsForUser`) and CAS-reseal residual plaintext under the
 * destination key (e.g. leftover from a prior `plaintext_reseal_failed`
 * rollback). Anything still plaintext fails the adoption — never report success.
 */

import {
  getAccountScopedStorageDriver,
} from "@/lib/account/account-scope";
import {
  ACCOUNT_ISOLATED_STORAGE_KEYS,
  scopedStorageKey,
  type StorageDriver,
} from "@/lib/account/user-scoped-storage";
import {
  accountHasLocalEncryptionBinding,
} from "@/lib/crypto/offline-encryption-binding";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "@/lib/crypto/note-envelope";
import {
  clearWrappedVaultKey,
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
  writeVaultEncryptionEnabled,
  writeWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import type { WrappedVaultKeyRecord } from "@/lib/crypto/vault-key";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import {
  countUnencryptedAtRest,
  encryptExistingPlaintextAtRest,
  getUnderlyingVaultStorage,
  readRawVaultBlob,
} from "@/lib/crypto/note-migration";
import {
  compareAndSetRawRevisionMarkdown,
  compareAndSetRawVaultBlob,
} from "@/lib/crypto/vault-raw-blob-cas";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { VaultNoteAlreadyExistsError } from "@/lib/vault/errors";
import type { VaultStorage } from "@/types/vault";
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
} from "@/lib/inference/credentials/storage";
import {
  rewrapByokCredentialsForAdoption,
  rollbackRewrappedByokCredentialsIfUnchanged,
} from "@/lib/inference/credentials/adoption-rewrap";
import {
  isLocalGuestUserId,
  type AdoptLocalGuestVaultResult,
} from "./local-guest-identity";

/** Short plaintext collides with envelope prefix / base64 alphabet (e.g. "", "v", "1"). */
const NONTRIVIAL_PLAINTEXT_LEAK_MIN_CHARS = 8;

type DestinationRevisionSnapshot = {
  revisionId: string;
  markdown: string;
};

type ImportedNoteRecord = {
  path: string;
  noteId: string;
  revisionId: string;
  rawContent: string;
};

type SealedHeadRecord = {
  path: string;
  noteId: string | null;
  revisionId: string | null;
  priorRaw: string;
  sealedRaw: string;
};

type SealedRevisionRecord = {
  revisionId: string;
  priorMarkdown: string;
  sealedMarkdown: string;
};

export type AdoptionRollbackConflict = {
  kind:
    | "imported_note_delete"
    | "sealed_head_restore"
    | "sealed_revision_restore"
    | "encryption_binding_retained"
    | "plaintext_reseal_failed";
  path?: string;
  noteId?: string;
  revisionId?: string;
  reason: string;
};

type RevisionPatchStorage = VaultStorage & {
  listAllRevisionsForUser?: (
    userId: string,
  ) => Promise<Array<{ revisionId: string; markdown: string | null }>>;
  patchRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    markdown: string,
  ) => Promise<unknown>;
  getRevision?: (
    userId: string,
    revisionId: string,
  ) => Promise<{
    revisionId: string;
    noteId: string;
    path: string;
    markdown: string | null;
  } | null>;
  getNoteHead?: (
    userId: string,
    path: string,
  ) => Promise<{
    noteId: string;
    currentRevisionId: string;
    deleted?: boolean;
  } | null>;
  writeCreateOnly?: (
    userId: string,
    path: string,
    content: string,
  ) => Promise<"created" | "already_exists">;
  deleteWithExpectedRevision?: (
    userId: string,
    path: string,
    expectedRevisionId: string | null,
  ) => Promise<"deleted" | "conflict">;
  /**
   * Prefer for adoption rollback of create-only imports: removes head + history
   * when the note is still exactly what adoption wrote (no tombstone ciphertext).
   */
  expungeUnchangedNote?: (
    userId: string,
    path: string,
    expected: {
      noteId: string;
      revisionId: string;
      rawContent: string;
    },
  ) => Promise<"expunged" | "conflict">;
  compareAndSetNoteContent?: (
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ) => Promise<"written" | "conflict" | "deleted" | "missing">;
  compareAndSetRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ) => Promise<"written" | "conflict" | "deleted" | "missing">;
};

let beforeAdoptionImportWriteHookForTests:
  | ((ctx: { path: string; clerkUserId: string }) => void | Promise<void>)
  | null = null;

/** Test-only: runs immediately before an atomic create-only import write. */
export function setBeforeAdoptionImportWriteHookForTests(
  hook:
    | ((ctx: { path: string; clerkUserId: string }) => void | Promise<void>)
    | null,
): void {
  beforeAdoptionImportWriteHookForTests = hook;
}

async function snapshotDestinationPlaintextRevisions(
  storage: VaultStorage,
  userId: string,
): Promise<DestinationRevisionSnapshot[]> {
  const underlying = getUnderlyingVaultStorage(storage) as RevisionPatchStorage;
  const snapshots: DestinationRevisionSnapshot[] = [];
  if (typeof underlying.listAllRevisionsForUser === "function") {
    for (const row of await underlying.listAllRevisionsForUser(userId)) {
      if (row.markdown != null && !isEncryptedNoteEnvelope(row.markdown)) {
        snapshots.push({ revisionId: row.revisionId, markdown: row.markdown });
      }
    }
    return snapshots;
  }
  if (!isRevisionCapableStorage(underlying)) {
    return snapshots;
  }
  for (const head of await underlying.listNoteHeads(userId)) {
    for (const revision of await underlying.listRevisions(userId, head.noteId)) {
      if (revision.markdown != null && !isEncryptedNoteEnvelope(revision.markdown)) {
        snapshots.push({
          revisionId: revision.revisionId,
          markdown: revision.markdown,
        });
      }
    }
  }
  return snapshots;
}

let afterAdoptionDestinationSealHookForTests:
  | ((ctx: {
      kind: "head" | "revision";
      path?: string;
      revisionId?: string;
    }) => void | Promise<void>)
  | null = null;

/**
 * Test-only: runs immediately after a destination head/revision seal is recorded
 * for CAS rollback (encrypted-guest → plaintext-destination path).
 */
export function setAfterAdoptionDestinationSealHookForTests(
  hook:
    | ((ctx: {
        kind: "head" | "revision";
        path?: string;
        revisionId?: string;
      }) => void | Promise<void>)
    | null,
): void {
  afterAdoptionDestinationSealHookForTests = hook;
}

let beforeAdoptionRollbackPlaintextRestoreHookForTests:
  | ((ctx: { clerkUserId: string }) => void | Promise<void>)
  | null = null;

/**
 * Test-only: runs on the disable path immediately before sealed snapshots are
 * CAS-restored to plaintext (after the pre-restore retain decision).
 */
export function setBeforeAdoptionRollbackPlaintextRestoreHookForTests(
  hook: ((ctx: { clerkUserId: string }) => void | Promise<void>) | null,
): void {
  beforeAdoptionRollbackPlaintextRestoreHookForTests = hook;
}

let beforeAdoptionRollbackResealHookForTests:
  | ((ctx: { clerkUserId: string; session: VaultKeySession }) => void | Promise<void>)
  | null = null;

/**
 * Test-only: runs on retain-key rollback exits immediately before scanning and
 * resealing any plaintext still at rest under the retained key.
 */
export function setBeforeAdoptionRollbackResealHookForTests(
  hook:
    | ((ctx: {
        clerkUserId: string;
        session: VaultKeySession;
      }) => void | Promise<void>)
    | null,
): void {
  beforeAdoptionRollbackResealHookForTests = hook;
}

export type EncryptedGuestAdoptionErrorCode =
  | "consent_required"
  | "guest_decrypt_failed"
  | "destination_unlock_failed"
  | "reseal_failed"
  | "readability_verification_failed"
  | "raw_storage_verification_failed"
  | "adopt_requires_local_guest_user"
  | "adopt_requires_clerk_user"
  | "rollback_conflict";

export class EncryptedGuestAdoptionError extends Error {
  readonly code: EncryptedGuestAdoptionErrorCode;
  readonly rollbackConflicts: AdoptionRollbackConflict[];
  override readonly cause?: unknown;

  constructor(
    code: EncryptedGuestAdoptionErrorCode,
    message: string,
    options?: {
      cause?: unknown;
      rollbackConflicts?: AdoptionRollbackConflict[];
    },
  ) {
    super(message);
    this.name = "EncryptedGuestAdoptionError";
    this.code = code;
    this.cause = options?.cause;
    this.rollbackConflicts = options?.rollbackConflicts ?? [];
  }
}

export type GuestAdoptionEncryptionNeeds = {
  guestEncrypted: boolean;
  destinationEncrypted: boolean;
  needsGuestPassphrase: boolean;
  needsDestinationPassphrase: boolean;
  /** True when unlock/consent is required (any encrypted side). */
  requiresConsent: boolean;
};

function resolveBaseStorage(base?: StorageDriver | null): StorageDriver | null {
  if (base) return base;
  if (typeof globalThis.localStorage === "undefined") return null;
  return globalThis.localStorage as unknown as StorageDriver;
}

async function guestVaultHasEncryptedNotes(
  underlying: VaultStorage,
  guestUserId: string,
): Promise<boolean> {
  const paths = await underlying.list(guestUserId, "", true);
  for (const path of paths) {
    const raw = await underlying.read(guestUserId, path);
    if (raw != null && isEncryptedNoteEnvelope(raw)) {
      return true;
    }
  }
  return false;
}

/** True when the guest vault has a wrap and/or ciphertext that needs reseal. */
export async function localGuestVaultRequiresEncryptedAdoptionConsent(input: {
  guestUserId: string;
  storage: VaultStorage;
  baseStorage?: StorageDriver | null;
  /** When set, also require consent if the destination account is already encrypted. */
  clerkUserId?: string;
}): Promise<boolean> {
  const needs = await inspectGuestAdoptionEncryptionNeeds(input);
  return needs.requiresConsent;
}

/** Inspect which passphrases/consent are required for guest → destination adoption. */
export async function inspectGuestAdoptionEncryptionNeeds(input: {
  guestUserId: string;
  storage: VaultStorage;
  baseStorage?: StorageDriver | null;
  clerkUserId?: string;
}): Promise<GuestAdoptionEncryptionNeeds> {
  if (!isLocalGuestUserId(input.guestUserId)) {
    return {
      guestEncrypted: false,
      destinationEncrypted: false,
      needsGuestPassphrase: false,
      needsDestinationPassphrase: false,
      requiresConsent: false,
    };
  }
  const base = resolveBaseStorage(input.baseStorage);
  const underlying = getUnderlyingVaultStorage(input.storage);
  const guestEncrypted =
    accountHasLocalEncryptionBinding(input.guestUserId, base) ||
    (await guestVaultHasEncryptedNotes(underlying, input.guestUserId));
  const destinationEncrypted =
    input.clerkUserId != null &&
    !isLocalGuestUserId(input.clerkUserId) &&
    accountHasLocalEncryptionBinding(input.clerkUserId, base);

  return {
    guestEncrypted,
    destinationEncrypted,
    needsGuestPassphrase: guestEncrypted,
    needsDestinationPassphrase: destinationEncrypted,
    requiresConsent: guestEncrypted || destinationEncrypted,
  };
}

function migrateNonVaultIsolatedKeys(input: {
  guestUserId: string;
  clerkUserId: string;
  base: StorageDriver;
}): string[] {
  const keysMigrated: string[] = [];
  for (const logicalKey of ACCOUNT_ISOLATED_STORAGE_KEYS) {
    // Wrap / encryption flags are handled explicitly during reseal setup.
    // BYOK is AAD-bound to userId — rewrapped earlier, never byte-copied.
    if (
      logicalKey === "0xmem.vault.wrapped-key" ||
      logicalKey === "0xmem.vault.encryption-enabled" ||
      logicalKey === "0xmem.vault.wrapped-key-pending" ||
      logicalKey === "0xmem.vault.rotation-state" ||
      logicalKey === BYOK_CREDENTIALS_STORAGE_KEY
    ) {
      continue;
    }
    const guestKey = scopedStorageKey(logicalKey, input.guestUserId);
    const clerkKey = scopedStorageKey(logicalKey, input.clerkUserId);
    const guestValue = input.base.getItem(guestKey);
    if (guestValue == null) continue;
    if (input.base.getItem(clerkKey) == null) {
      input.base.setItem(clerkKey, guestValue);
      keysMigrated.push(logicalKey);
    }
  }
  return keysMigrated;
}

/**
 * Verify a migrated note is genuinely sealed under the destination identity in
 * raw storage (ciphertext envelope + AAD), not merely readable via decrypt helpers.
 */
export async function verifyAdoptedNoteRawSealedUnderDestination(input: {
  storage: VaultStorage;
  clerkUserId: string;
  guestUserId: string;
  path: string;
  plaintext: string;
  destinationSession: VaultKeySession;
}): Promise<void> {
  const underlying = getUnderlyingVaultStorage(input.storage);
  const raw = await readRawVaultBlob(underlying, input.clerkUserId, input.path);
  if (raw == null) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_raw_missing",
    );
  }
  if (!isEncryptedNoteEnvelope(raw)) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_raw_not_encrypted",
    );
  }
  if (peekEnvelopeCipherVersion(raw) == null) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_raw_envelope_unparseable",
    );
  }
  if (raw === input.plaintext) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_raw_stored_as_plaintext",
    );
  }
  // Empty / 1-char plaintext always substring-matches envelope prefix or base64.
  if (
    input.plaintext.length >= NONTRIVIAL_PLAINTEXT_LEAK_MIN_CHARS &&
    raw.includes(input.plaintext)
  ) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_raw_plaintext_leak",
    );
  }

  const unlocked = input.destinationSession.getUnlocked();
  if (!unlocked) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_locked_during_verify",
    );
  }

  // Decrypt under destination userId AAD must succeed.
  let underDest: string;
  try {
    underDest = await decryptNoteContent({
      vaultKey: unlocked.vaultKey,
      userId: input.clerkUserId,
      path: input.path,
      envelope: raw,
    });
  } catch (error) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      error instanceof Error ? error.message : "destination_aad_decrypt_failed",
    );
  }
  if (underDest !== input.plaintext) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_plaintext_mismatch",
    );
  }

  // Decrypt under guest userId AAD must fail — proves reseal bound to destination.
  let guestAadSucceeded = false;
  try {
    await decryptNoteContent({
      vaultKey: unlocked.vaultKey,
      userId: input.guestUserId,
      path: input.path,
      envelope: raw,
    });
    guestAadSucceeded = true;
  } catch {
    guestAadSucceeded = false;
  }
  if (guestAadSucceeded) {
    throw new EncryptedGuestAdoptionError(
      "raw_storage_verification_failed",
      "destination_still_bound_to_guest_aad",
    );
  }
}

async function createOnlyImportNote(
  clerkStorage: EncryptedVaultStorage,
  clerkUserId: string,
  path: string,
  plaintext: string,
): Promise<"created" | "already_exists"> {
  if (beforeAdoptionImportWriteHookForTests) {
    await beforeAdoptionImportWriteHookForTests({ path, clerkUserId });
  }
  if (typeof clerkStorage.writeCreateOnly !== "function") {
    throw new EncryptedGuestAdoptionError(
      "reseal_failed",
      "destination_storage_no_create_only",
    );
  }
  return clerkStorage.writeCreateOnly(clerkUserId, path, plaintext);
}

/**
 * Record an import only when the live destination note still decrypts to the
 * plaintext we just create-only wrote. If another writer replaced the note in
 * the window after create-only returned, return null so rollback will not
 * delete the concurrent writer's identity/revision/raw content.
 */
async function recordImportedNoteIfStillOurs(input: {
  clerkStorage: EncryptedVaultStorage;
  underlying: RevisionPatchStorage;
  clerkUserId: string;
  path: string;
  expectedPlaintext: string;
}): Promise<ImportedNoteRecord | null> {
  const head =
    typeof input.underlying.getNoteHead === "function"
      ? await input.underlying.getNoteHead(input.clerkUserId, input.path)
      : null;
  const rawContent = await readRawVaultBlob(
    input.underlying,
    input.clerkUserId,
    input.path,
  );
  if (
    head == null ||
    head.deleted ||
    !head.currentRevisionId ||
    rawContent == null
  ) {
    throw new EncryptedGuestAdoptionError(
      "reseal_failed",
      "destination_import_identity_missing",
    );
  }
  let livePlain: string | null;
  try {
    livePlain = await input.clerkStorage.read(input.clerkUserId, input.path);
  } catch {
    return null;
  }
  if (livePlain !== input.expectedPlaintext) {
    return null;
  }
  return {
    path: input.path,
    noteId: head.noteId,
    revisionId: head.currentRevisionId,
    rawContent,
  };
}

/**
 * Adopt a guest vault that requires encryption handling (cases 2–4).
 * Does not bind account scope or clear the guest pointer — caller commits the
 * switch only after this resolves successfully.
 */
export async function adoptEncryptedLocalGuestVaultOnSignIn(input: {
  guestUserId: string;
  clerkUserId: string;
  /** Must be the literal consent token — silent / missing consent throws. */
  consent: "adopt_encrypted";
  /** Required when the guest vault is encrypted. */
  guestPassphrase?: string;
  /**
   * Required when the destination account is already encrypted.
   * May differ from the guest passphrase (case 4).
   * When destination is plaintext and guest is encrypted, defaults to guestPassphrase
   * for installing/unlocking the copied wrap.
   */
  destinationPassphrase?: string;
  storage: VaultStorage;
  baseStorage?: StorageDriver | null;
}): Promise<AdoptLocalGuestVaultResult> {
  if (input.consent !== "adopt_encrypted") {
    throw new EncryptedGuestAdoptionError(
      "consent_required",
      "Encrypted guest vault adoption requires explicit consent",
    );
  }
  if (!isLocalGuestUserId(input.guestUserId)) {
    throw new EncryptedGuestAdoptionError(
      "adopt_requires_local_guest_user",
      "adopt_requires_local_guest_user",
    );
  }
  if (!input.clerkUserId || isLocalGuestUserId(input.clerkUserId)) {
    throw new EncryptedGuestAdoptionError(
      "adopt_requires_clerk_user",
      "adopt_requires_clerk_user",
    );
  }

  const base = resolveBaseStorage(input.baseStorage);
  if (!base) {
    throw new EncryptedGuestAdoptionError(
      "reseal_failed",
      "account_storage_unavailable",
    );
  }

  const guestDriver = getAccountScopedStorageDriver(input.guestUserId, base);
  const clerkDriver = getAccountScopedStorageDriver(input.clerkUserId, base);
  if (!guestDriver || !clerkDriver) {
    throw new EncryptedGuestAdoptionError(
      "reseal_failed",
      "account_scoped_driver_unavailable",
    );
  }

  const underlying = getUnderlyingVaultStorage(
    input.storage,
  ) as RevisionPatchStorage;
  const needs = await inspectGuestAdoptionEncryptionNeeds({
    guestUserId: input.guestUserId,
    clerkUserId: input.clerkUserId,
    storage: underlying,
    baseStorage: base,
  });

  if (!needs.requiresConsent) {
    throw new EncryptedGuestAdoptionError(
      "consent_required",
      "encrypted_adoption_not_required_use_plaintext_path",
    );
  }

  // Preserve leading/trailing spaces — they are significant for key derivation.
  const guestPassphrase = input.guestPassphrase ?? "";
  const destinationPassphrase =
    input.destinationPassphrase !== undefined &&
    input.destinationPassphrase !== null
      ? input.destinationPassphrase
      : needs.destinationEncrypted
        ? ""
        : guestPassphrase;

  if (needs.needsGuestPassphrase && guestPassphrase.length === 0) {
    throw new EncryptedGuestAdoptionError(
      "guest_decrypt_failed",
      "guest_passphrase_required",
    );
  }
  if (needs.needsDestinationPassphrase && destinationPassphrase.length === 0) {
    throw new EncryptedGuestAdoptionError(
      "destination_unlock_failed",
      "destination_passphrase_required",
    );
  }

  const guestSession = new VaultKeySession(guestDriver);
  const clerkSession = new VaultKeySession(clerkDriver);

  // Snapshot destination encryption + any pre-existing plaintext we may seal.
  const priorDestinationWrap = readWrappedVaultKey(clerkDriver);
  const priorDestinationEncryptionEnabled = readVaultEncryptionEnabled(clerkDriver);
  let installedDestinationWrap = false;
  let enabledDestinationEncryption = false;

  const importedNotes: ImportedNoteRecord[] = [];
  /** Paths whose raw content we mutated in-place (case 3 seal-before-enable). */
  const sealedExistingSnapshots = new Map<string, string>();
  let sealedHeads: SealedHeadRecord[] = [];
  let sealedRevisions: SealedRevisionRecord[] = [];
  /** Raw revision markdown snapshotted before sealing (case 3). */
  let sealedExistingRevisionSnapshots: DestinationRevisionSnapshot[] = [];
  let notesImported = 0;
  let notesSkipped = 0;
  let notesConflicted = 0;
  /** Exact BYOK record bytes written during rewrap; cleared on rollback. */
  let byokRewrapWrittenRaw: string | null = null;

  const rollbackDestination = async (): Promise<AdoptionRollbackConflict[]> => {
    const conflicts: AdoptionRollbackConflict[] = [];

    if (byokRewrapWrittenRaw != null) {
      rollbackRewrappedByokCredentialsIfUnchanged({
        clerkUserId: input.clerkUserId,
        base,
        writtenRaw: byokRewrapWrittenRaw,
      });
      byokRewrapWrittenRaw = null;
    }

    for (const imported of importedNotes) {
      try {
        let outcome: "deleted" | "conflict" = "conflict";
        if (typeof underlying.expungeUnchangedNote === "function") {
          // Prefer hard removal of create-only import rows so rollback does not
          // leave deleted markers + encrypted create/delete history that would
          // falsely retain the destination wrap (P1-1).
          const expunged = await underlying.expungeUnchangedNote(
            input.clerkUserId,
            imported.path,
            {
              noteId: imported.noteId,
              revisionId: imported.revisionId,
              rawContent: imported.rawContent,
            },
          );
          outcome = expunged === "expunged" ? "deleted" : "conflict";
        } else if (typeof underlying.deleteWithExpectedRevision === "function") {
          outcome = await underlying.deleteWithExpectedRevision(
            input.clerkUserId,
            imported.path,
            imported.revisionId,
          );
        } else {
          // Fail closed: without CAS delete we refuse to clobber concurrent edits.
          const head =
            typeof underlying.getNoteHead === "function"
              ? await underlying.getNoteHead(input.clerkUserId, imported.path)
              : null;
          const raw = await readRawVaultBlob(
            underlying,
            input.clerkUserId,
            imported.path,
          );
          if (
            head &&
            !head.deleted &&
            head.noteId === imported.noteId &&
            head.currentRevisionId === imported.revisionId &&
            raw === imported.rawContent
          ) {
            await underlying.delete(input.clerkUserId, imported.path);
            outcome = "deleted";
          }
        }
        if (outcome !== "deleted") {
          conflicts.push({
            kind: "imported_note_delete",
            path: imported.path,
            noteId: imported.noteId,
            revisionId: imported.revisionId,
            reason: "destination_note_modified_since_import",
          });
        }
      } catch {
        conflicts.push({
          kind: "imported_note_delete",
          path: imported.path,
          noteId: imported.noteId,
          revisionId: imported.revisionId,
          reason: "destination_note_delete_failed",
        });
      }
    }

    // Decide retain-vs-disable BEFORE any plaintext restore. Restoring sealed
    // snapshots to prior plaintext while keeping the key leaves plaintext at
    // rest in an encryption-enabled store.
    const importedDeleteConflicts = conflicts.filter(
      (c) => c.kind === "imported_note_delete",
    );
    const mustRetainKey = await destinationStillDependsOnInstalledKey({
      underlying,
      clerkUserId: input.clerkUserId,
      installedDestinationWrap,
      enabledDestinationEncryption,
      importedDeleteConflicts,
      sealedHeads,
      sealedRevisions,
      beforePlaintextRestore: true,
    });

    if (mustRetainKey) {
      // Keep sealed ciphertext under the retained key. Surface restore conflicts
      // for heads/revisions another writer changed (same kinds as failed CAS).
      for (const head of sealedHeads) {
        try {
          const raw = await readRawVaultBlob(
            underlying,
            input.clerkUserId,
            head.path,
          );
          if (raw !== head.sealedRaw) {
            const outcome =
              raw == null
                ? ((await underlying.exists(input.clerkUserId, head.path))
                    ? "deleted"
                    : "missing")
                : "conflict";
            conflicts.push({
              kind: "sealed_head_restore",
              path: head.path,
              noteId: head.noteId ?? undefined,
              revisionId: head.revisionId ?? undefined,
              reason: `head_restore_${outcome}`,
            });
          }
        } catch {
          conflicts.push({
            kind: "sealed_head_restore",
            path: head.path,
            noteId: head.noteId ?? undefined,
            revisionId: head.revisionId ?? undefined,
            reason: "head_restore_failed",
          });
        }
      }

      for (const revision of sealedRevisions) {
        try {
          if (typeof underlying.getRevision !== "function") {
            conflicts.push({
              kind: "sealed_revision_restore",
              revisionId: revision.revisionId,
              reason: "revision_restore_failed",
            });
            continue;
          }
          const row = await underlying.getRevision(
            input.clerkUserId,
            revision.revisionId,
          );
          const current = row?.markdown ?? null;
          if (current !== revision.sealedMarkdown) {
            const outcome = current == null ? "missing" : "conflict";
            conflicts.push({
              kind: "sealed_revision_restore",
              revisionId: revision.revisionId,
              reason: `revision_restore_${outcome}`,
            });
          }
        } catch {
          conflicts.push({
            kind: "sealed_revision_restore",
            revisionId: revision.revisionId,
            reason: "revision_restore_failed",
          });
        }
      }

      // Unsealed / never-restored plaintext must not remain at rest while the
      // key is retained (e.g. partial destination seal left sibling notes plain).
      const resealConflicts = await resealAllPlaintextUnderRetainedKey({
        underlying,
        clerkUserId: input.clerkUserId,
        session: clerkSession,
      });
      conflicts.push(...resealConflicts);

      // Surviving ciphertext must remain unlockable — keep the wrap and ensure
      // encryption-enabled so the session unlock gate is available.
      try {
        if (!readVaultEncryptionEnabled(clerkDriver)) {
          writeVaultEncryptionEnabled(clerkDriver, true);
          enabledDestinationEncryption = true;
        }
      } catch {
        // Best-effort recoverability preference; wrap retention still applies.
      }
      conflicts.push({
        kind: "encryption_binding_retained",
        reason: "surviving_ciphertext_depends_on_destination_key",
      });
      return conflicts;
    }

    if (beforeAdoptionRollbackPlaintextRestoreHookForTests) {
      await beforeAdoptionRollbackPlaintextRestoreHookForTests({
        clerkUserId: input.clerkUserId,
      });
    }

    for (const head of sealedHeads) {
      try {
        const outcome = await compareAndSetRawVaultBlob(
          underlying,
          input.clerkUserId,
          head.path,
          head.sealedRaw,
          head.priorRaw,
        );
        if (outcome !== "written") {
          // CAS failure (concurrent edit / missing) — re-check below must run.
          conflicts.push({
            kind: "sealed_head_restore",
            path: head.path,
            noteId: head.noteId ?? undefined,
            revisionId: head.revisionId ?? undefined,
            reason: `head_restore_${outcome}`,
          });
        }
      } catch {
        conflicts.push({
          kind: "sealed_head_restore",
          path: head.path,
          noteId: head.noteId ?? undefined,
          revisionId: head.revisionId ?? undefined,
          reason: "head_restore_failed",
        });
      }
    }

    for (const revision of sealedRevisions) {
      try {
        const outcome = await compareAndSetRawRevisionMarkdown(
          underlying,
          input.clerkUserId,
          revision.revisionId,
          revision.sealedMarkdown,
          revision.priorMarkdown,
        );
        if (outcome !== "written") {
          // CAS failure — re-check below must run.
          conflicts.push({
            kind: "sealed_revision_restore",
            revisionId: revision.revisionId,
            reason: `revision_restore_${outcome}`,
          });
        }
      } catch {
        conflicts.push({
          kind: "sealed_revision_restore",
          revisionId: revision.revisionId,
          reason: "revision_restore_failed",
        });
      }
    }

    // Post-restore re-check (always — especially after any CAS restore conflict):
    // a concurrent encrypted edit between the pre-check and CAS restore can leave
    // ciphertext that still depends on the key.
    const mustRetainAfterRestore = await destinationStillDependsOnInstalledKey({
      underlying,
      clerkUserId: input.clerkUserId,
      installedDestinationWrap,
      enabledDestinationEncryption,
      importedDeleteConflicts,
      sealedHeads,
      sealedRevisions,
    });

    if (mustRetainAfterRestore) {
      // Scan every head/revision (not only restored snapshots) so any plaintext
      // left at rest under the retained key is resealed or explicitly reported.
      const resealConflicts = await resealAllPlaintextUnderRetainedKey({
        underlying,
        clerkUserId: input.clerkUserId,
        session: clerkSession,
      });
      conflicts.push(...resealConflicts);
      try {
        if (!readVaultEncryptionEnabled(clerkDriver)) {
          writeVaultEncryptionEnabled(clerkDriver, true);
          enabledDestinationEncryption = true;
        }
      } catch {
        // Best-effort recoverability preference; wrap retention still applies.
      }
      conflicts.push({
        kind: "encryption_binding_retained",
        reason: "surviving_ciphertext_depends_on_destination_key",
      });
      return conflicts;
    }

    restoreDestinationEncryptionBinding({
      driver: clerkDriver,
      priorWrap: priorDestinationWrap,
      priorEncryptionEnabled: priorDestinationEncryptionEnabled,
      installedDestinationWrap,
      enabledDestinationEncryption,
    });

    return conflicts;
  };

  try {
    // --- Unlock / prepare guest side ---
    if (needs.guestEncrypted) {
      try {
        await guestSession.unlock(guestPassphrase);
      } catch (error) {
        throw new EncryptedGuestAdoptionError(
          "guest_decrypt_failed",
          error instanceof Error ? error.message : "guest_unlock_failed",
        );
      }
      if (!readWrappedVaultKey(guestDriver)) {
        throw new EncryptedGuestAdoptionError(
          "guest_decrypt_failed",
          "guest_wrap_missing",
        );
      }
    }

    // --- Prepare destination encryption binding ---
    if (needs.destinationEncrypted) {
      // Case 2 / 4: destination already encrypted — unlock with dest passphrase.
      try {
        await clerkSession.unlock(destinationPassphrase);
      } catch (error) {
        throw new EncryptedGuestAdoptionError(
          "destination_unlock_failed",
          error instanceof Error ? error.message : "destination_unlock_failed",
        );
      }
    } else if (needs.guestEncrypted) {
      // Case 3: encrypted guest → plaintext destination.
      // Install guest wrap material so we can seal under dest identity, but do
      // NOT flip encryption-on until existing destination plaintext is sealed.
      const guestWrap = readWrappedVaultKey(guestDriver);
      if (!guestWrap) {
        throw new EncryptedGuestAdoptionError(
          "guest_decrypt_failed",
          "guest_wrap_missing",
        );
      }
      if (priorDestinationWrap == null) {
        writeWrappedVaultKey(clerkDriver, guestWrap);
        installedDestinationWrap = true;
      }
      try {
        await clerkSession.unlock(destinationPassphrase || guestPassphrase);
      } catch (error) {
        throw new EncryptedGuestAdoptionError(
          "destination_unlock_failed",
          error instanceof Error ? error.message : "destination_unlock_failed",
        );
      }

      // Snapshot + seal every existing destination plaintext note AND revision
      // history BEFORE enabling encryption-on on the destination account.
      // Rollback must restore both; otherwise deleting the dest key leaves
      // revision history permanently encrypted under a gone key.
      const destPaths = await underlying.list(input.clerkUserId, "", true);
      for (const path of destPaths) {
        const raw = await readRawVaultBlob(underlying, input.clerkUserId, path);
        if (raw == null || isEncryptedNoteEnvelope(raw)) continue;
        sealedExistingSnapshots.set(path, raw);
      }
      sealedExistingRevisionSnapshots =
        await snapshotDestinationPlaintextRevisions(
          underlying,
          input.clerkUserId,
        );
      const unlocked = clerkSession.requireUnlocked();
      const priorByPath = sealedExistingSnapshots;
      const priorByRevisionId = new Map(
        sealedExistingRevisionSnapshots.map((snap) => [
          snap.revisionId,
          snap.markdown,
        ]),
      );

      // Track seal CAS successes incrementally so a later failure still has
      // identity/raw records for conditional rollback. Only record seals whose
      // expected blob matches our pre-seal snapshot (never a concurrent writer's).
      const trackingStorage = new Proxy(underlying, {
        get(target, prop, receiver) {
          if (prop === "compareAndSetNoteContent") {
            return async (
              userId: string,
              path: string,
              expected: string,
              next: string,
            ) => {
              if (typeof target.compareAndSetNoteContent !== "function") {
                throw new EncryptedGuestAdoptionError(
                  "reseal_failed",
                  "destination_storage_no_note_cas",
                );
              }
              const outcome = await target.compareAndSetNoteContent(
                userId,
                path,
                expected,
                next,
              );
              if (
                outcome === "written" &&
                userId === input.clerkUserId &&
                priorByPath.get(path) === expected &&
                isEncryptedNoteEnvelope(next)
              ) {
                const head =
                  typeof target.getNoteHead === "function"
                    ? await target.getNoteHead(userId, path)
                    : null;
                sealedHeads.push({
                  path,
                  noteId: head && !head.deleted ? head.noteId : null,
                  revisionId:
                    head && !head.deleted ? head.currentRevisionId : null,
                  priorRaw: expected,
                  sealedRaw: next,
                });
                if (afterAdoptionDestinationSealHookForTests) {
                  await afterAdoptionDestinationSealHookForTests({
                    kind: "head",
                    path,
                  });
                }
              }
              return outcome;
            };
          }
          if (prop === "compareAndSetRevisionMarkdown") {
            return async (
              userId: string,
              revisionId: string,
              expected: string,
              next: string,
            ) => {
              if (typeof target.compareAndSetRevisionMarkdown !== "function") {
                throw new EncryptedGuestAdoptionError(
                  "reseal_failed",
                  "destination_storage_no_revision_cas",
                );
              }
              const outcome = await target.compareAndSetRevisionMarkdown(
                userId,
                revisionId,
                expected,
                next,
              );
              if (
                outcome === "written" &&
                userId === input.clerkUserId &&
                priorByRevisionId.get(revisionId) === expected &&
                isEncryptedNoteEnvelope(next)
              ) {
                sealedRevisions.push({
                  revisionId,
                  priorMarkdown: expected,
                  sealedMarkdown: next,
                });
                if (afterAdoptionDestinationSealHookForTests) {
                  await afterAdoptionDestinationSealHookForTests({
                    kind: "revision",
                    revisionId,
                  });
                }
              }
              return outcome;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function"
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      }) as RevisionPatchStorage;

      const sealProgress = await encryptExistingPlaintextAtRest({
        storage: trackingStorage,
        userId: input.clerkUserId,
        session: unlocked,
      });
      if (sealProgress.errors > 0) {
        throw new EncryptedGuestAdoptionError(
          "reseal_failed",
          "destination_existing_plaintext_seal_failed",
        );
      }
      // Concurrent writers during seal leave plaintext or diverge from our
      // snapshots — refuse to enable encryption-on over unresolved plaintext.
      const remainingPlain = await countUnencryptedAtRest(
        underlying,
        input.clerkUserId,
      );
      if (remainingPlain.total > 0) {
        throw new EncryptedGuestAdoptionError(
          "reseal_failed",
          "destination_plaintext_remains_after_seal",
        );
      }

      // Every snapshotted destination note must still decrypt as OUR plaintext.
      // If a concurrent writer changed a note and seal retry encrypted their
      // bytes, verification fails; we will not have recorded that seal for
      // restore-to-our-prior (expected would not match our snapshot).
      for (const [path, priorPlain] of sealedExistingSnapshots) {
        await verifyAdoptedNoteRawSealedUnderDestination({
          storage: underlying,
          clerkUserId: input.clerkUserId,
          guestUserId: input.guestUserId,
          path,
          plaintext: priorPlain,
          destinationSession: clerkSession,
        });
      }

      if (!priorDestinationEncryptionEnabled) {
        writeVaultEncryptionEnabled(clerkDriver, true);
        enabledDestinationEncryption = true;
      }
    }

    const guestStorage = needs.guestEncrypted
      ? new EncryptedVaultStorage(underlying, buildVaultCryptoAccess(guestSession))
      : underlying;
    const clerkStorage = new EncryptedVaultStorage(
      underlying,
      buildVaultCryptoAccess(clerkSession),
    );

    // Destination encryption must be on for EncryptedVaultStorage writes.
    if (!clerkSession.isEncryptionEnabled()) {
      writeVaultEncryptionEnabled(clerkDriver, true);
      enabledDestinationEncryption = true;
    }

    await clerkStorage.prepareEncryptionAtRest(input.clerkUserId);

    // Rewrap BYOK under destination AAD before note import so a later failure
    // can roll the destination credential slot back (never leave guest-sealed
    // ciphertext looking "configured" for the Clerk identity).
    const byokRewrap = await rewrapByokCredentialsForAdoption({
      guestUserId: input.guestUserId,
      clerkUserId: input.clerkUserId,
      base,
      guestVaultKey: guestSession.getUnlocked()?.vaultKey ?? null,
      destinationVaultKey: clerkSession.getUnlocked()?.vaultKey ?? null,
    });
    if (byokRewrap.status === "rewrapped") {
      byokRewrapWrittenRaw = byokRewrap.writtenRaw;
    }

    const paths = await underlying.list(input.guestUserId, "", true);
    for (const path of paths) {
      let plaintext: string | null;
      try {
        if (needs.guestEncrypted) {
          plaintext = await guestStorage.read(input.guestUserId, path);
        } else {
          const raw = await underlying.read(input.guestUserId, path);
          if (raw != null && isEncryptedNoteEnvelope(raw)) {
            throw new EncryptedGuestAdoptionError(
              "guest_decrypt_failed",
              "guest_ciphertext_without_binding",
            );
          }
          plaintext = raw;
        }
      } catch (error) {
        if (error instanceof EncryptedGuestAdoptionError) throw error;
        throw new EncryptedGuestAdoptionError(
          "guest_decrypt_failed",
          error instanceof Error ? error.message : "guest_note_decrypt_failed",
        );
      }
      if (plaintext === null) {
        continue;
      }

      let createOutcome: "created" | "already_exists";
      try {
        createOutcome = await createOnlyImportNote(
          clerkStorage,
          input.clerkUserId,
          path,
          plaintext,
        );
      } catch (error) {
        if (error instanceof VaultNoteAlreadyExistsError) {
          createOutcome = "already_exists";
        } else if (error instanceof EncryptedGuestAdoptionError) {
          throw error;
        } else {
          throw new EncryptedGuestAdoptionError(
            "reseal_failed",
            error instanceof Error ? error.message : "destination_write_failed",
          );
        }
      }

      if (createOutcome === "already_exists") {
        // Concurrent destination creation is a conflict — never overwrite.
        let existingPlain: string | null = null;
        try {
          existingPlain = await clerkStorage.read(input.clerkUserId, path);
        } catch {
          notesConflicted += 1;
          continue;
        }
        if (existingPlain === plaintext) {
          notesSkipped += 1;
          continue;
        }
        notesConflicted += 1;
        continue;
      }

      const imported = await recordImportedNoteIfStillOurs({
        clerkStorage,
        underlying,
        clerkUserId: input.clerkUserId,
        path,
        expectedPlaintext: plaintext,
      });
      if (imported == null) {
        // Concurrent writer replaced our create-only note before we could
        // record its identity — do not track for delete (would clobber them).
        notesConflicted += 1;
        continue;
      }
      importedNotes.push(imported);

      // Decrypted readability check (identity already matched expected plaintext).
      let verified: string | null;
      try {
        verified = await clerkStorage.read(input.clerkUserId, path);
      } catch (error) {
        throw new EncryptedGuestAdoptionError(
          "readability_verification_failed",
          error instanceof Error ? error.message : "destination_read_failed",
        );
      }
      if (verified !== plaintext) {
        throw new EncryptedGuestAdoptionError(
          "readability_verification_failed",
          "destination_plaintext_mismatch",
        );
      }

      // Raw IDB / underlying storage verification before finalizing this note.
      await verifyAdoptedNoteRawSealedUnderDestination({
        storage: underlying,
        clerkUserId: input.clerkUserId,
        guestUserId: input.guestUserId,
        path,
        plaintext,
        destinationSession: clerkSession,
      });
      notesImported += 1;
    }

    const keysMigrated = migrateNonVaultIsolatedKeys({
      guestUserId: input.guestUserId,
      clerkUserId: input.clerkUserId,
      base,
    });
    if (
      readWrappedVaultKey(clerkDriver) != null &&
      !keysMigrated.includes("0xmem.vault.wrapped-key")
    ) {
      keysMigrated.push("0xmem.vault.wrapped-key");
    }
    if (
      byokRewrapWrittenRaw != null &&
      !keysMigrated.includes(BYOK_CREDENTIALS_STORAGE_KEY)
    ) {
      keysMigrated.push(BYOK_CREDENTIALS_STORAGE_KEY);
    }

    // Success gate: encryption-enabled destinations must have zero plaintext
    // heads/revisions. Repairs residual plaintext from a prior
    // plaintext_reseal_failed rollback (or any other leftover) via CAS under
    // the destination key; refuse success if anything remains unsealed.
    // Keep byokRewrapWrittenRaw until this passes so failure still rolls BYOK back.
    if (readVaultEncryptionEnabled(clerkDriver)) {
      const residualConflicts = await resealAllPlaintextUnderRetainedKey({
        underlying,
        clerkUserId: input.clerkUserId,
        session: clerkSession,
      });
      if (residualConflicts.length > 0) {
        throw new EncryptedGuestAdoptionError(
          "reseal_failed",
          "destination_plaintext_remains_before_success",
          { rollbackConflicts: residualConflicts },
        );
      }
    }

    // Adoption succeeded — keep the rewrapped BYOK (do not roll it back).
    byokRewrapWrittenRaw = null;

    return {
      notesImported,
      notesSkipped,
      notesConflicted,
      keysMigrated,
    };
  } catch (error) {
    const conflicts = await rollbackDestination();
    if (conflicts.length > 0) {
      throw new EncryptedGuestAdoptionError(
        "rollback_conflict",
        error instanceof Error ? error.message : "adoption_rollback_incomplete",
        { cause: error, rollbackConflicts: conflicts },
      );
    }
    throw error;
  } finally {
    guestSession.lock();
    clerkSession.lock();
  }
}

/**
 * When rollback retains the destination key, scan every note head and every
 * revision and CAS-reseal any plaintext under that key. Anything still
 * plaintext afterwards yields an explicit `plaintext_reseal_failed` conflict —
 * never leave plaintext at rest while encryption stays enabled.
 */
async function resealAllPlaintextUnderRetainedKey(input: {
  underlying: RevisionPatchStorage;
  clerkUserId: string;
  session: VaultKeySession;
}): Promise<AdoptionRollbackConflict[]> {
  const conflicts: AdoptionRollbackConflict[] = [];

  if (beforeAdoptionRollbackResealHookForTests) {
    await beforeAdoptionRollbackResealHookForTests({
      clerkUserId: input.clerkUserId,
      session: input.session,
    });
  }

  const unlocked = input.session.getUnlocked();
  const reportedHeads = new Set<string>();
  const reportedRevisions = new Set<string>();

  const pushHeadConflict = (
    path: string,
    reason: string,
    ids?: { noteId?: string; revisionId?: string },
  ) => {
    if (reportedHeads.has(path)) return;
    reportedHeads.add(path);
    conflicts.push({
      kind: "plaintext_reseal_failed",
      path,
      noteId: ids?.noteId,
      revisionId: ids?.revisionId,
      reason,
    });
  };

  const pushRevisionConflict = (
    revisionId: string,
    reason: string,
    ids?: { path?: string; noteId?: string },
  ) => {
    if (reportedRevisions.has(revisionId)) return;
    reportedRevisions.add(revisionId);
    conflicts.push({
      kind: "plaintext_reseal_failed",
      path: ids?.path,
      noteId: ids?.noteId,
      revisionId,
      reason,
    });
  };

  const paths = await input.underlying.list(input.clerkUserId, "", true);
  for (const path of paths) {
    try {
      const raw = await readRawVaultBlob(
        input.underlying,
        input.clerkUserId,
        path,
      );
      if (raw == null || isEncryptedNoteEnvelope(raw)) {
        continue;
      }
      const head =
        typeof input.underlying.getNoteHead === "function"
          ? await input.underlying.getNoteHead(input.clerkUserId, path)
          : null;
      const noteId = head && !head.deleted ? head.noteId : undefined;
      const revisionId =
        head && !head.deleted ? head.currentRevisionId : undefined;
      if (!unlocked) {
        pushHeadConflict(path, "session_locked", { noteId, revisionId });
        continue;
      }
      const snapshot = raw;
      const envelope = await encryptNoteContent({
        vaultKey: unlocked.vaultKey,
        keyId: unlocked.keyId,
        userId: input.clerkUserId,
        path,
        plaintext: snapshot,
        noteId,
        revisionId,
      });
      const outcome = await compareAndSetRawVaultBlob(
        input.underlying,
        input.clerkUserId,
        path,
        snapshot,
        envelope,
      );
      if (outcome !== "written") {
        const again = await readRawVaultBlob(
          input.underlying,
          input.clerkUserId,
          path,
        );
        if (again != null && !isEncryptedNoteEnvelope(again)) {
          pushHeadConflict(path, "reseal_cas_conflict", { noteId, revisionId });
        }
      }
    } catch {
      const again = await readRawVaultBlob(
        input.underlying,
        input.clerkUserId,
        path,
      ).catch(() => null);
      if (again != null && !isEncryptedNoteEnvelope(again)) {
        pushHeadConflict(path, "reseal_failed");
      }
    }
  }

  if (typeof input.underlying.listAllRevisionsForUser === "function") {
    for (const row of await input.underlying.listAllRevisionsForUser(
      input.clerkUserId,
    )) {
      try {
        if (row.markdown == null || isEncryptedNoteEnvelope(row.markdown)) {
          continue;
        }
        const revisionId = row.revisionId;
        const detail =
          typeof input.underlying.getRevision === "function"
            ? await input.underlying.getRevision(input.clerkUserId, revisionId)
            : null;
        const path = detail?.path;
        const noteId = detail?.noteId;
        if (!unlocked) {
          pushRevisionConflict(revisionId, "session_locked", { path, noteId });
          continue;
        }
        const snapshot = row.markdown;
        if (path == null) {
          pushRevisionConflict(revisionId, "reseal_failed", { noteId });
          continue;
        }
        const envelope = await encryptNoteContent({
          vaultKey: unlocked.vaultKey,
          keyId: unlocked.keyId,
          userId: input.clerkUserId,
          path,
          plaintext: snapshot,
          noteId,
          revisionId,
        });
        const outcome = await compareAndSetRawRevisionMarkdown(
          input.underlying,
          input.clerkUserId,
          revisionId,
          snapshot,
          envelope,
        );
        if (outcome !== "written") {
          const again =
            typeof input.underlying.getRevision === "function"
              ? await input.underlying.getRevision(
                  input.clerkUserId,
                  revisionId,
                )
              : null;
          if (
            again?.markdown != null &&
            !isEncryptedNoteEnvelope(again.markdown)
          ) {
            pushRevisionConflict(revisionId, "reseal_cas_conflict", {
              path: again.path,
              noteId: again.noteId,
            });
          }
        }
      } catch {
        pushRevisionConflict(row.revisionId, "reseal_failed");
      }
    }
  }

  // Final sweep: never fail silently — anything still plaintext is reported.
  for (const path of await input.underlying.list(input.clerkUserId, "", true)) {
    const raw = await readRawVaultBlob(
      input.underlying,
      input.clerkUserId,
      path,
    );
    if (raw != null && !isEncryptedNoteEnvelope(raw)) {
      pushHeadConflict(
        path,
        unlocked ? "plaintext_remains" : "session_locked",
      );
    }
  }
  if (typeof input.underlying.listAllRevisionsForUser === "function") {
    for (const row of await input.underlying.listAllRevisionsForUser(
      input.clerkUserId,
    )) {
      if (row.markdown != null && !isEncryptedNoteEnvelope(row.markdown)) {
        pushRevisionConflict(
          row.revisionId,
          unlocked ? "plaintext_remains" : "session_locked",
        );
      }
    }
  }

  return conflicts;
}

async function destinationStillDependsOnInstalledKey(input: {
  underlying: RevisionPatchStorage;
  clerkUserId: string;
  installedDestinationWrap: boolean;
  enabledDestinationEncryption: boolean;
  importedDeleteConflicts: AdoptionRollbackConflict[];
  sealedHeads: SealedHeadRecord[];
  sealedRevisions: SealedRevisionRecord[];
  /**
   * When true, treat sealedRaw / sealedMarkdown that we are about to restore as
   * removable ciphertext. Only ciphertext that would survive that restore (or
   * imported notes we could not delete) forces key retention.
   */
  beforePlaintextRestore?: boolean;
}): Promise<boolean> {
  if (!input.installedDestinationWrap && !input.enabledDestinationEncryption) {
    return false;
  }
  // Notes we imported and could not CAS-delete still hold dest-key ciphertext.
  if (input.importedDeleteConflicts.length > 0) {
    return true;
  }

  const sealedHeadByPath = new Map(
    input.sealedHeads.map((head) => [head.path, head.sealedRaw] as const),
  );
  const sealedRevisionById = new Map(
    input.sealedRevisions.map(
      (revision) => [revision.revisionId, revision.sealedMarkdown] as const,
    ),
  );

  const ciphertextWouldSurviveRestore = (raw: string, expectedSealed: string | undefined) => {
    if (!isEncryptedNoteEnvelope(raw)) return false;
    if (!input.beforePlaintextRestore) return true;
    // Pre-restore: sealed snapshots we can CAS back to plaintext do not force retain.
    return expectedSealed === undefined || raw !== expectedSealed;
  };

  for (const head of input.sealedHeads) {
    const raw = await readRawVaultBlob(
      input.underlying,
      input.clerkUserId,
      head.path,
    );
    if (raw != null && ciphertextWouldSurviveRestore(raw, head.sealedRaw)) {
      return true;
    }
  }
  if (typeof input.underlying.getRevision === "function") {
    for (const revision of input.sealedRevisions) {
      const row = await input.underlying.getRevision(
        input.clerkUserId,
        revision.revisionId,
      );
      if (
        row?.markdown != null &&
        ciphertextWouldSurviveRestore(row.markdown, revision.sealedMarkdown)
      ) {
        return true;
      }
    }
  }
  // Seal-before-enable may have encrypted concurrent bytes before verification
  // failed — those envelopes were never recorded in sealedHeads for restore.
  if (input.installedDestinationWrap) {
    const paths = await input.underlying.list(input.clerkUserId, "", true);
    for (const path of paths) {
      const raw = await readRawVaultBlob(
        input.underlying,
        input.clerkUserId,
        path,
      );
      if (
        raw != null &&
        ciphertextWouldSurviveRestore(raw, sealedHeadByPath.get(path))
      ) {
        return true;
      }
    }
    if (typeof input.underlying.listAllRevisionsForUser === "function") {
      for (const row of await input.underlying.listAllRevisionsForUser(
        input.clerkUserId,
      )) {
        if (
          row.markdown != null &&
          ciphertextWouldSurviveRestore(
            row.markdown,
            sealedRevisionById.get(row.revisionId),
          )
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function restoreDestinationEncryptionBinding(input: {
  driver: NonNullable<ReturnType<typeof getAccountScopedStorageDriver>>;
  priorWrap: WrappedVaultKeyRecord | null;
  priorEncryptionEnabled: boolean;
  installedDestinationWrap: boolean;
  enabledDestinationEncryption: boolean;
}): void {
  try {
    if (input.installedDestinationWrap) {
      if (input.priorWrap == null) {
        clearWrappedVaultKey(input.driver);
      } else {
        writeWrappedVaultKey(input.driver, input.priorWrap);
      }
    }
    if (input.enabledDestinationEncryption) {
      writeVaultEncryptionEnabled(input.driver, input.priorEncryptionEnabled);
    }
  } catch {
    // Best-effort encryption-state rollback.
  }
}
