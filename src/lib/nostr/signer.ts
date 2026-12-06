import type { NostrSigner } from "@/types/nostr-signer";
import { LocalKeyNostrSigner } from "./signers/local-key-signer";

let activeSigner: NostrSigner | null = null;
let persistedSignerLoad: Promise<boolean> | null = null;

/** Active browser signer session (client). Injectable in tests via {@link setNostrSigner}. */
export function getNostrSigner(): NostrSigner | null {
  return activeSigner;
}

export function setNostrSigner(signer: NostrSigner | null): void {
  activeSigner = signer;
}

/**
 * Idempotent: hydrate in-memory signer from localStorage when a key exists.
 * Safe alongside NostrIdentitySettings doing the same load on mount.
 */
export async function ensurePersistedNostrSignerLoaded(): Promise<boolean> {
  if (activeSigner) return true;
  if (persistedSignerLoad) return persistedSignerLoad;
  persistedSignerLoad = (async () => {
    if (typeof globalThis.localStorage === "undefined") return false;
    const driver = globalThis.localStorage;
    if (!LocalKeyNostrSigner.hasPersistedKey(driver)) return false;
    const local = new LocalKeyNostrSigner(driver);
    if (!(await local.loadFromStorage())) return false;
    if (!activeSigner) {
      setNostrSigner(local);
    }
    return true;
  })();
  try {
    return await persistedSignerLoad;
  } finally {
    persistedSignerLoad = null;
  }
}