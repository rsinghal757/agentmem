import { clearAccountScope, getActiveAccountUserId } from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import { getInnerClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  clearRememberedVaultUserId,
  readOfflineVaultUserId,
} from "@/lib/vault/client/offline-vault-user";

/**
 * Forget the remembered vault user id after an explicit sign-out. Local notes are
 * kept: they stay keyed by user id in IndexedDB and are never shown to another
 * account. Only call this for a user-initiated sign-out, never for passive auth loss.
 *
 * Also tears down in-memory Nostr signer, vault key session, relay publishers,
 * and sync runtime so Account B cannot inherit Account A's secrets.
 */
export function clearOfflineVaultIdentityOnSignOut(): void {
  ensureAccountRuntimeTeardownRegistered();
  const leaving = readOfflineVaultUserId() ?? getActiveAccountUserId();
  clearRememberedVaultUserId();
  void clearAccountScope({ previousUserId: leaving, reason: "sign_out" });
}

/**
 * Permanently delete the given user's local-only IndexedDB notes. Requires an
 * explicit `confirmed: true` from a user confirmation; never call automatically.
 * Returns whether notes were purged.
 */
export async function purgeOfflineVaultNotes(options: {
  confirmed: boolean;
  userId?: string | null;
}): Promise<boolean> {
  const userId = options.userId ?? readOfflineVaultUserId();
  if (options.confirmed !== true || !userId) {
    return false;
  }
  try {
    await getInnerClientVaultStorage().clearUserNotes(userId);
    return true;
  } catch {
    return false;
  }
}
