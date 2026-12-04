import { getInnerClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  clearRememberedVaultUserId,
  readOfflineVaultUserId,
} from "@/lib/vault/client/offline-vault-user";

/**
 * Forget the remembered vault user id after an explicit sign-out. Local notes are
 * kept: they stay keyed by user id in IndexedDB and are never shown to another
 * account. Only call this for a user-initiated sign-out, never for passive auth loss.
 */
export function clearOfflineVaultIdentityOnSignOut(): void {
  clearRememberedVaultUserId();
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
