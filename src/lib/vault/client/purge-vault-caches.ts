import { cache } from "swr/_internal";

const VAULT_SWR_SCOPES = new Set([
  "vault-files",
  "vault-file",
  "vault-recent",
  "vault-graph",
  "vault-search",
]);

function isVaultSwrCacheKey(key: unknown): boolean {
  if (!Array.isArray(key) || key.length < 2) return false;
  return VAULT_SWR_SCOPES.has(String(key[0]));
}

/** Drop cached plaintext vault payloads from SWR after lock (no revalidation). */
export async function purgeDecryptedVaultCaches(): Promise<void> {
  for (const key of [...cache.keys()]) {
    if (isVaultSwrCacheKey(key)) {
      cache.delete(key);
    }
  }
}

export function vaultCacheValueContainsPlaintext(value: unknown, needle: string): boolean {
  if (value == null) return false;
  try {
    return JSON.stringify(value).includes(needle);
  } catch {
    return false;
  }
}