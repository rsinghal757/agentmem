/**
 * Consent-based adoption of an encrypted local-guest vault into a Clerk user.
 *
 * Flow (only after explicit consent):
 * 1. Decrypt guest notes under the guest key/scope
 * 2. Reseal under the destination identity
 * 3. Verify readability under the destination before committing the switch
 * 4. On any failure, roll back destination writes and leave the guest vault intact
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
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import {
  clearWrappedVaultKey,
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
  writeVaultEncryptionEnabled,
  writeWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import type { WrappedVaultKeyRecord } from "@/lib/crypto/vault-key";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import { getUnderlyingVaultStorage } from "@/lib/crypto/note-migration";
import type { VaultStorage } from "@/types/vault";
import {
  isLocalGuestUserId,
  type AdoptLocalGuestVaultResult,
} from "./local-guest-identity";

export type EncryptedGuestAdoptionErrorCode =
  | "consent_required"
  | "guest_decrypt_failed"
  | "reseal_failed"
  | "readability_verification_failed"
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

function resolveBaseStorage(base?: StorageDriver | null): StorageDriver | null {
  if (base) return base;
  if (typeof globalThis.localStorage === "undefined") return null;
  return globalThis.localStorage as unknown as StorageDriver;
}

/** True when the guest vault has a wrap and/or ciphertext that needs reseal. */
export async function localGuestVaultRequiresEncryptedAdoptionConsent(input: {
  guestUserId: string;
  storage: VaultStorage;
  baseStorage?: StorageDriver | null;
}): Promise<boolean> {
  if (!isLocalGuestUserId(input.guestUserId)) {
    return false;
  }
  const base = resolveBaseStorage(input.baseStorage);
  if (accountHasLocalEncryptionBinding(input.guestUserId, base)) {
    return true;
  }
  const underlying = getUnderlyingVaultStorage(input.storage);
  const paths = await underlying.list(input.guestUserId, "", true);
  for (const path of paths) {
    const raw = await underlying.read(input.guestUserId, path);
    if (raw != null && isEncryptedNoteEnvelope(raw)) {
      return true;
    }
  }
  return false;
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
 * Adopt an encrypted guest vault only after explicit consent.
 * Does not bind account scope or clear the guest pointer — caller commits the
 * switch only after this resolves successfully.
 */
export async function adoptEncryptedLocalGuestVaultOnSignIn(input: {
  guestUserId: string;
  clerkUserId: string;
  /** Must be the literal consent token — silent / missing consent throws. */
  consent: "adopt_encrypted";
  guestPassphrase: string;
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
  const guestSession = new VaultKeySession(guestDriver);
  try {
    await guestSession.unlock(input.guestPassphrase);
  } catch (error) {
    throw new EncryptedGuestAdoptionError(
      "guest_decrypt_failed",
      error instanceof Error ? error.message : "guest_unlock_failed",
    );
  }

  const guestWrap = readWrappedVaultKey(guestDriver);
  if (!guestWrap) {
    guestSession.lock();
    throw new EncryptedGuestAdoptionError(
      "guest_decrypt_failed",
      "guest_wrap_missing",
    );
  }

  // Snapshot destination encryption state so rollback can fully unpollute the
  // Clerk account if reseal / verification fails mid-adoption.
  const priorDestinationWrap = readWrappedVaultKey(clerkDriver);
  const priorDestinationEncryptionEnabled = readVaultEncryptionEnabled(clerkDriver);
  let installedDestinationWrap = false;
  let enabledDestinationEncryption = false;

  // Install destination wrap (same material) when the Clerk slot is empty so
  // resealed envelopes can unlock under the destination identity.
  if (priorDestinationWrap == null) {
    writeWrappedVaultKey(clerkDriver, guestWrap);
    writeVaultEncryptionEnabled(clerkDriver, true);
    installedDestinationWrap = true;
    enabledDestinationEncryption = true;
  } else if (!priorDestinationEncryptionEnabled) {
    writeVaultEncryptionEnabled(clerkDriver, true);
    enabledDestinationEncryption = true;
  }

  const clerkSession = new VaultKeySession(clerkDriver);
  const writtenPaths: string[] = [];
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
    restoreDestinationEncryptionBinding({
      driver: clerkDriver,
      priorWrap: priorDestinationWrap,
      priorEncryptionEnabled: priorDestinationEncryptionEnabled,
      installedDestinationWrap,
      enabledDestinationEncryption,
    });
  };

  try {
    try {
      await clerkSession.unlock(input.guestPassphrase);
    } catch (error) {
      throw new EncryptedGuestAdoptionError(
        "reseal_failed",
        error instanceof Error ? error.message : "destination_unlock_failed",
      );
    }

    const guestStorage = new EncryptedVaultStorage(
      underlying,
      buildVaultCryptoAccess(guestSession),
    );
    const clerkStorage = new EncryptedVaultStorage(
      underlying,
      buildVaultCryptoAccess(clerkSession),
    );

    const paths = await underlying.list(input.guestUserId, "", true);
    await clerkStorage.prepareEncryptionAtRest(input.clerkUserId);
    for (const path of paths) {
      let plaintext: string | null;
      try {
        plaintext = await guestStorage.read(input.guestUserId, path);
      } catch (error) {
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
      notesImported += 1;
    }

    const keysMigrated = migrateNonVaultIsolatedKeys({
      guestUserId: input.guestUserId,
      clerkUserId: input.clerkUserId,
      base,
    });
    // Destination wrap was installed above when empty.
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
    // Abort cleanly: remove partial destination writes and restore the
    // destination account's prior encryption key / encryption-on flag.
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
