import type { NostrSigner } from "@/types/nostr-signer";
import {
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
  getAccountScopedStorageDriver,
} from "@/lib/account/account-scope";
import { LocalKeyNostrSigner } from "./signers/local-key-signer";

let activeSigner: NostrSigner | null = null;
let activeSignerOwnerUserId: string | null = null;
let persistedSignerLoad: Promise<boolean> | null = null;

/** Active browser signer session (client). Injectable in tests via {@link setNostrSigner}. */
export function getNostrSigner(expectedUserId?: string | null): NostrSigner | null {
  if (expectedUserId != null && activeSignerOwnerUserId !== expectedUserId) {
    return null;
  }
  const activeUserId = getActiveAccountUserId();
  if (
    activeUserId != null &&
    activeSignerOwnerUserId != null &&
    activeSignerOwnerUserId !== activeUserId
  ) {
    return null;
  }
  return activeSigner;
}

export function getNostrSignerOwnerUserId(): string | null {
  return activeSignerOwnerUserId;
}

export function setNostrSigner(
  signer: NostrSigner | null,
  ownerUserId?: string | null,
): void {
  if (!signer) {
    activeSigner = null;
    activeSignerOwnerUserId = null;
    return;
  }
  activeSigner = signer;
  activeSignerOwnerUserId = ownerUserId ?? getActiveAccountUserId();
}

/** Zero and drop the in-memory signer (account teardown). */
export function clearNostrSignerForAccountTeardown(): void {
  const previous = activeSigner;
  activeSigner = null;
  activeSignerOwnerUserId = null;
  persistedSignerLoad = null;
  if (previous && typeof previous.disconnect === "function") {
    try {
      void previous.disconnect();
    } catch {
      // ignore disconnect failures during teardown
    }
  }
}

/**
 * Idempotent: hydrate in-memory signer from the active account's scoped storage.
 * Safe alongside NostrIdentitySettings doing the same load on mount.
 */
export async function ensurePersistedNostrSignerLoaded(
  userId?: string | null,
): Promise<boolean> {
  const scopeUserId = userId ?? getActiveAccountUserId();
  if (activeSigner) {
    if (scopeUserId != null && activeSignerOwnerUserId !== scopeUserId) {
      return false;
    }
    return true;
  }
  if (!scopeUserId) return false;
  if (persistedSignerLoad) return persistedSignerLoad;
  persistedSignerLoad = (async () => {
    const driver =
      getAccountScopedStorageDriver(scopeUserId) ?? getActiveAccountStorageDriver();
    if (!driver) return false;
    if (!LocalKeyNostrSigner.hasPersistedKey(driver)) return false;
    const local = new LocalKeyNostrSigner(driver);
    if (!(await local.loadFromStorage())) return false;
    if (!activeSigner) {
      setNostrSigner(local, scopeUserId);
    }
    return true;
  })();
  try {
    return await persistedSignerLoad;
  } finally {
    persistedSignerLoad = null;
  }
}