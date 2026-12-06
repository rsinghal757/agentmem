import { getVaultLockEpoch } from "@/lib/crypto/vault-session-lock";
import { readOfflineVaultUserId } from "./offline-vault-user";

/** SWR cache segment for the active offline vault (matches OfflineVaultModeProvider). */
export function readOfflineVaultCacheKey(): string | null {
  const userId = readOfflineVaultUserId();
  if (!userId) return null;
  return `local:${userId}:lk${getVaultLockEpoch()}`;
}