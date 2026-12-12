import {
  getActiveAccountStorageDriver,
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
} from "./account-scope";
import type { StorageDriver } from "./user-scoped-storage";
import { ACCOUNT_SCOPED_KEY_SUFFIX } from "./user-scoped-storage";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

/**
 * Resolve the account-scoped localStorage driver for UI / client helpers.
 * Prefers the active account scope, then the remembered offline user.
 */
export function resolveAccountLocalStorageDriver(
  userId?: string | null,
): StorageDriver | null {
  const id = userId ?? getActiveAccountUserId() ?? readOfflineVaultUserId();
  if (!id) return null;
  return getAccountScopedStorageDriver(id) ?? getActiveAccountStorageDriver();
}

/** True when a storage event key belongs to a logical account-isolated key. */
export function isAccountScopedStorageEventKey(
  eventKey: string | null,
  logicalKey: string,
): boolean {
  if (eventKey == null) return false;
  if (eventKey === logicalKey) return true;
  return eventKey.startsWith(`${logicalKey}${ACCOUNT_SCOPED_KEY_SUFFIX}`);
}
