/**
 * Offline / cold-start encryption binding helpers.
 *
 * When a remembered vault user has an account-scoped wrap, vault IO must wait
 * until that account scope is bound and (when encryption is enabled) unlocked.
 * Fail closed: never treat an unbound encrypted vault as plaintext.
 */

import {
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import type { StorageDriver } from "@/lib/account/user-scoped-storage";
import {
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
  type VaultKeyStorageDriver,
} from "./vault-key-storage";
import { VaultLockedError } from "./vault-session";

export type OfflineVaultAccessGate =
  | { status: "open" }
  | { status: "bind_required"; userId: string }
  | { status: "unlock_required"; userId: string };

/** True when the user namespace has a persisted wrap + encryption-enabled preference. */
export function accountHasLocalEncryptionBinding(
  userId: string,
  base?: StorageDriver | null,
): boolean {
  if (!userId) return false;
  const driver = getAccountScopedStorageDriver(userId, base);
  if (!driver) return false;
  return vaultDriverHasEncryptionBinding(driver);
}

export function vaultDriverHasEncryptionBinding(
  driver: VaultKeyStorageDriver,
): boolean {
  return readWrappedVaultKey(driver) != null && readVaultEncryptionEnabled(driver);
}

/**
 * Decide whether offline / cold-start vault UI may open the editor, or must
 * bind scope / unlock first. Encrypted vaults fail closed when unbound.
 */
export function resolveOfflineVaultAccessGate(input: {
  rememberedUserId: string | null;
  activeUserId?: string | null;
  encryptionEnabledOnActiveSession: boolean;
  vaultUnlocked: boolean;
  rememberedUserHasEncryptionBinding: boolean;
}): OfflineVaultAccessGate {
  const remembered = input.rememberedUserId;
  if (!remembered) {
    return { status: "open" };
  }

  if (!input.rememberedUserHasEncryptionBinding) {
    return { status: "open" };
  }

  const active = input.activeUserId ?? getActiveAccountUserId();
  if (active !== remembered) {
    return { status: "bind_required", userId: remembered };
  }

  if (!input.encryptionEnabledOnActiveSession || !input.vaultUnlocked) {
    return { status: "unlock_required", userId: remembered };
  }

  return { status: "open" };
}

/**
 * Refuse vault mutation / decrypt paths when this account has encryption at
 * rest but the live session is not bound/unlocked for that account.
 */
export function assertAccountEncryptionBindingReady(input: {
  userId: string;
  encryptionEnabledOnActiveSession: boolean;
  vaultUnlocked: boolean;
  accountHasEncryptionBinding: boolean;
  activeUserId?: string | null;
}): void {
  if (!input.accountHasEncryptionBinding) {
    return;
  }
  const active = input.activeUserId ?? getActiveAccountUserId();
  if (active !== input.userId) {
    throw new VaultLockedError(
      "Vault encryption binding is not established for this account",
    );
  }
  if (!input.encryptionEnabledOnActiveSession || !input.vaultUnlocked) {
    throw new VaultLockedError(
      "Unlock vault encryption before accessing encrypted offline vault data",
    );
  }
}
