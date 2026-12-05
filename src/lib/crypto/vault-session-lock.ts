import { purgeDecryptedVaultCaches } from "@/lib/vault/client/purge-vault-caches";

export const VAULT_LOCK_EPOCH_STORAGE_KEY = "0xmem.vault.lock-epoch";
export const VAULT_SESSION_LOCKED_EVENT = "vault-session-locked";

let lockEpoch = 0;

export function getVaultLockEpoch(): number {
  return lockEpoch;
}

export type VaultSessionLockedListener = (epoch: number) => void;

const listeners = new Set<VaultSessionLockedListener>();

export function subscribeVaultSessionLocked(listener: VaultSessionLockedListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Zero in-memory key material listeners should purge decrypted UI caches. */
export function notifyVaultSessionLocked(): void {
  lockEpoch += 1;
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.setItem(VAULT_LOCK_EPOCH_STORAGE_KEY, String(lockEpoch));
  }
  if (typeof globalThis.dispatchEvent === "function") {
    globalThis.dispatchEvent(
      new CustomEvent(VAULT_SESSION_LOCKED_EVENT, { detail: { epoch: lockEpoch } }),
    );
  }
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  void purgeDecryptedVaultCaches();
}

export function syncVaultLockEpochFromStorage(): number | null {
  if (typeof globalThis.localStorage === "undefined") return null;
  const raw = globalThis.localStorage.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY);
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= lockEpoch) return null;
  lockEpoch = parsed;
  void purgeDecryptedVaultCaches();
  return lockEpoch;
}

/** Purge decrypted caches and notify lock-epoch subscribers (no epoch bump). */
export function refreshVaultLockEpochConsumers(): void {
  void purgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
}

/** Local tab: bump epoch and publish so other tabs remount (unlock / local remount). */
export function bumpVaultLockEpochForLocalRemount(): number {
  lockEpoch += 1;
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.setItem(VAULT_LOCK_EPOCH_STORAGE_KEY, String(lockEpoch));
  }
  void purgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  return lockEpoch;
}

/** Peer tab: advance in-memory epoch only — never write localStorage (avoids ping-pong). */
export function bumpVaultLockEpochFromPeerTab(): number {
  lockEpoch += 1;
  void purgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  return lockEpoch;
}

/** Cross-tab storage event: adopt peer epoch for SWR remount without locking. */
export function adoptVaultLockEpochFromPeerStorage(): number | null {
  const synced = syncVaultLockEpochFromStorage();
  if (synced === null) return null;
  refreshVaultLockEpochConsumers();
  return synced;
}

export function resetVaultLockEpochForTests(): void {
  lockEpoch = 0;
  listeners.clear();
}