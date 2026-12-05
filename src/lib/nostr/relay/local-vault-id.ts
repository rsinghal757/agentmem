export const OFFLINE_VAULT_ID_KEY = "0xmem.offline.vaultId";

const SYNC_VAULT_ID_DOMAIN = "0xmem:sync-vault:v1:";

export type VaultIdDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function bytesToUuid(bytes: Uint8Array): string {
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

/** Deterministic sync vault id shared across devices for the same Nostr signer (plaintext sync). */
export async function deriveSyncVaultIdFromPubkey(pubkeyHex: string): Promise<string> {
  const normalized = pubkeyHex.trim().toLowerCase();
  const material = new TextEncoder().encode(`${SYNC_VAULT_ID_DOMAIN}${normalized}`);
  const digest = await crypto.subtle.digest("SHA-256", material);
  const bytes = new Uint8Array(digest);
  const cloned = bytes.slice(0, 16);
  cloned[6] = (cloned[6]! & 0x0f) | 0x40;
  cloned[8] = (cloned[8]! & 0x3f) | 0x80;
  return bytesToUuid(cloned);
}

/** @deprecated Random ids break multi-device sync; use {@link deriveSyncVaultIdFromPubkey} with a signer. */
export function ensureLocalVaultId(driver: VaultIdDriver): string {
  const existing = driver.getItem(OFFLINE_VAULT_ID_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  driver.setItem(OFFLINE_VAULT_ID_KEY, created);
  return created;
}

export function readLocalVaultId(driver: VaultIdDriver): string | null {
  return driver.getItem(OFFLINE_VAULT_ID_KEY);
}

export function writeLocalVaultId(driver: VaultIdDriver, vaultId: string): void {
  driver.setItem(OFFLINE_VAULT_ID_KEY, vaultId);
}