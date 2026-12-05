import { registerVaultLockPurgeHandler } from "@/lib/crypto/vault-session-lock";
import { purgeDecryptedVaultCaches } from "@/lib/vault/client/purge-vault-caches";

let registered = false;

/** Call once from client shell so lock / epoch bumps drop decrypted SWR caches. */
export function ensureVaultLockPurgeRegistered(): void {
  if (registered) return;
  registered = true;
  registerVaultLockPurgeHandler(() => purgeDecryptedVaultCaches());
}