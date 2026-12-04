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

/** Advance epoch after a peer-tab vault session change so SWR keys remount. */
export function bumpVaultLockEpochFromPeerTab(): number {
  let next = lockEpoch + 1;
  if (typeof globalThis.localStorage !== "undefined") {
    const raw = globalThis.localStorage.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY);
    const stored = raw ? Number.parseInt(raw, 10) : 0;
    if (Number.isFinite(stored)) {
      next = Math.max(next, stored + 1);
    }
    lockEpoch = next;
    globalThis.localStorage.setItem(VAULT_LOCK_EPOCH_STORAGE_KEY, String(lockEpoch));
  } else {
    lockEpoch = next;
  }
  void purgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  return lockEpoch;
}

export function resetVaultLockEpochForTests(): void {
  lockEpoch = 0;
  listeners.clear();
}