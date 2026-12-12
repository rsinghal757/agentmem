import type { VaultPersistenceMode } from "@/lib/vault/client/mode";

/**
 * Local-first / encrypted / privacy-default vaults persist chat on-device.
 * Hosted vault mode continues to use `/api/chat/threads` + `/api/chat/history`.
 */
export function usesLocalChatPersistence(
  vaultMode: VaultPersistenceMode,
): boolean {
  return vaultMode === "local";
}

/**
 * Scope chat rows by account and active vault identity (mode + user + lock epoch).
 * Prevents hosted/local and lock-epoch chats from colliding in IndexedDB.
 */
export function chatPersistenceScopeId(
  userId: string,
  vaultCacheKey: string,
): string {
  return `${userId}\0${vaultCacheKey}`;
}
