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
 * On any failure: restore destination notes / key / encryption-on flag; leave guest intact.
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
  encryptExistingPlaintextAtRest,
  getUnderlyingVaultStorage,
  readRawVaultBlob,
  writeRawVaultBlob,
} from "@/lib/crypto/note-migration";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import type { VaultStorage } from "@/types/vault";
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

type RevisionPatchStorage = VaultStorage & {
  listAllRevisionsForUser?: (
    userId: string,
  ) => Promise<Array<{ revisionId: string; markdown: string | null }>>;
  patchRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    markdown: string,
  ) => Promise<unknown>;
};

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

async function restoreDestinationRevisionSnapshots(
  storage: VaultStorage,
  userId: string,
  snapshots: DestinationRevisionSnapshot[],
): Promise<void> {
  if (snapshots.length === 0) return;
  const underlying = getUnderlyingVaultStorage(storage) as RevisionPatchStorage;
  if (typeof underlying.patchRevisionMarkdown !== "function") {
    return;
  }
  for (const snap of snapshots) {
    try {
      await underlying.patchRevisionMarkdown(
        userId,
        snap.revisionId,
        snap.markdown,
      );
    } catch {
      // Best-effort restore of previously-plaintext destination revisions.
    }
  }
}

export type EncryptedGuestAdoptionErrorCode =
  | "consent_required"
  | "guest_decrypt_failed"
  | "destination_unlock_failed"
  | "reseal_failed"
  | "readability_verification_failed"
  | "raw_storage_verification_failed"
  | "adopt_requires_local_guest_user"
  | "adopt_requires_clerk_user";

export class EncryptedGuestAdoptionError extends Error {
  readonly code: EncryptedGuestAdoptionErrorCode;

  constructor(code: EncryptedGuestAdoptionErrorCode, message: string) {
    super(message);
    this.name = "EncryptedGuestAdoptionError";
    this.code = code;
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
    if (
      logicalKey === "0xmem.vault.wrapped-key" ||
      logicalKey === "0xmem.vault.encryption-enabled" ||
      logicalKey === "0xmem.vault.wrapped-key-pending" ||
      logicalKey === "0xmem.vault.rotation-state"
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

  const underlying = getUnderlyingVaultStorage(input.storage);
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

  const writtenPaths: string[] = [];
  /** Paths whose raw content we mutated in-place (case 3 seal-before-enable). */
  const sealedExistingSnapshots = new Map<string, string>();
  /** Raw revision markdown snapshotted before sealing (case 3). */
  let sealedExistingRevisionSnapshots: DestinationRevisionSnapshot[] = [];
  let notesImported = 0;
  let notesSkipped = 0;
  let notesConflicted = 0;

  const rollbackDestination = async () => {
    for (const path of writtenPaths) {
      try {
        await underlying.delete(input.clerkUserId, path);
      } catch {
        // Best-effort note rollback.
      }
    }
    for (const [path, priorRaw] of sealedExistingSnapshots) {
      try {
        await writeRawVaultBlob(underlying, input.clerkUserId, path, priorRaw);
      } catch {
        // Best-effort restore of previously-plaintext destination notes.
      }
    }
    await restoreDestinationRevisionSnapshots(
      underlying,
      input.clerkUserId,
      sealedExistingRevisionSnapshots,
    );
    restoreDestinationEncryptionBinding({
      driver: clerkDriver,
      priorWrap: priorDestinationWrap,
      priorEncryptionEnabled: priorDestinationEncryptionEnabled,
      installedDestinationWrap,
      enabledDestinationEncryption,
    });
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
      const sealProgress = await encryptExistingPlaintextAtRest({
        storage: underlying,
        userId: input.clerkUserId,
        session: unlocked,
      });
      if (sealProgress.errors > 0) {
        throw new EncryptedGuestAdoptionError(
          "reseal_failed",
          "destination_existing_plaintext_seal_failed",
        );
      }
      // Verify every previously-plaintext destination note is now sealed under dest AAD.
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

      const existingRaw = await underlying.read(input.clerkUserId, path);
      if (existingRaw != null) {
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

      try {
        await clerkStorage.write(input.clerkUserId, path, plaintext);
      } catch (error) {
        throw new EncryptedGuestAdoptionError(
          "reseal_failed",
          error instanceof Error ? error.message : "destination_write_failed",
        );
      }
      writtenPaths.push(path);

      // Decrypted readability check.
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

    return {
      notesImported,
      notesSkipped,
      notesConflicted,
      keysMigrated,
    };
  } catch (error) {
    await rollbackDestination();
    throw error;
  } finally {
    guestSession.lock();
    clerkSession.lock();
  }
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
