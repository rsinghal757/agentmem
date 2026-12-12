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
 * Durable chat scope by account + vault mode only.
 * Do **not** include lock-epoch / `vaultCacheKey`: unlock bumps epoch and must
 * not orphan IndexedDB conversations. Runtime remount still uses vaultCacheKey.
 */
export function chatPersistenceScopeId(
  userId: string,
  vaultMode: VaultPersistenceMode,
): string {
  return `${userId}\0${vaultMode}`;
}
