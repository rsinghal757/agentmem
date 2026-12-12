export const VAULT_LOCK_EPOCH_STORAGE_KEY = "0xmem.vault.lock-epoch";
export const VAULT_SESSION_LOCKED_EVENT = "vault-session-locked";

let lockEpoch = 0;

type VaultLockPurgeHandler = () => void | Promise<void>;
let vaultLockPurgeHandler: VaultLockPurgeHandler | null = null;
let vaultLockPurgeInFlight: Promise<void> | null = null;

/** Client-only: wire SWR plaintext purge (kept out of this module for server bundles). */
export function registerVaultLockPurgeHandler(handler: VaultLockPurgeHandler | null): void {
  vaultLockPurgeHandler = handler;
}

function schedulePurgeDecryptedVaultCaches(): void {
  if (!vaultLockPurgeHandler) return;
  try {
    const result = vaultLockPurgeHandler();
    if (result && typeof (result as Promise<void>).then === "function") {
      vaultLockPurgeInFlight = result as Promise<void>;
    }
  } catch {
    // Purge is best-effort; lock semantics do not depend on it.
  }
}

/** Await scheduled SWR purge in tests. */
export async function flushVaultSessionLockPurgeForTests(): Promise<void> {
  if (vaultLockPurgeInFlight) {
    await vaultLockPurgeInFlight;
    vaultLockPurgeInFlight = null;
  }
}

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
  schedulePurgeDecryptedVaultCaches();
}

export function syncVaultLockEpochFromStorage(): number | null {
  if (typeof globalThis.localStorage === "undefined") return null;
  const raw = globalThis.localStorage.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY);
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= lockEpoch) return null;
  lockEpoch = parsed;
  schedulePurgeDecryptedVaultCaches();
  return lockEpoch;
}

/** Purge decrypted caches and notify lock-epoch subscribers (no epoch bump). */
export function refreshVaultLockEpochConsumers(): void {
  schedulePurgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
}

/** Local tab: bump epoch in-process after unlock (no localStorage — peers must not remount). */
export function bumpVaultLockEpochForLocalUnlockRemount(): number {
  lockEpoch += 1;
  schedulePurgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  return lockEpoch;
}

/** Test/helper: bump epoch and publish to localStorage (simulates cross-tab lock invalidation). */
export function bumpVaultLockEpochForLocalRemount(): number {
  lockEpoch += 1;
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.setItem(VAULT_LOCK_EPOCH_STORAGE_KEY, String(lockEpoch));
  }
  schedulePurgeDecryptedVaultCaches();
  for (const listener of listeners) {
    listener(lockEpoch);
  }
  return lockEpoch;
}

/** Peer tab: advance in-memory epoch only — never write localStorage (avoids ping-pong). */
export function bumpVaultLockEpochFromPeerTab(): number {
  lockEpoch += 1;
  schedulePurgeDecryptedVaultCaches();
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
  vaultLockPurgeInFlight = null;
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.removeItem(VAULT_LOCK_EPOCH_STORAGE_KEY);
  }
}