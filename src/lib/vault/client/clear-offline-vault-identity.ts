import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  clearRememberedVaultUserId,
  readOfflineVaultUserId,
} from "@/lib/vault/client/offline-vault-user";

/**
 * Drop the remembered vault user id and purge that user's IndexedDB notes.
 * Hosted vault is unchanged; this targets shared-browser safety after sign-out.
 */
export async function clearOfflineVaultIdentityOnSignOut(): Promise<void> {
  const userId = readOfflineVaultUserId();
  clearRememberedVaultUserId();
  if (!userId) {
    return;
  }
  try {
    await getClientVaultStorage().clearUserNotes(userId);
  } catch {
    // Best-effort: sign-out must not fail if IDB is unavailable.
  }
}