import type { Key } from "swr";
import { cache, serialize } from "swr/_internal";

const VAULT_SWR_SCOPES = new Set([
  "vault-files",
  "vault-file",
  "vault-recent",
  "vault-graph",
  "vault-search",
]);

function vaultScopeFromSwrKey(key: unknown): string | null {
  if (Array.isArray(key) && key.length >= 1) {
    const scope = String(key[0]);
    return VAULT_SWR_SCOPES.has(scope) ? scope : null;
  }
  if (typeof key !== "string" || !key.startsWith("@")) {
    return null;
  }
  for (const scope of VAULT_SWR_SCOPES) {
    if (key.startsWith(`@"${scope}"`)) {
      return scope;
    }
  }
  return null;
}

function isVaultSwrCacheKey(key: unknown): boolean {
  return vaultScopeFromSwrKey(key) != null;
}

/** Drop cached plaintext vault payloads from SWR after lock (no revalidation). */
export async function purgeDecryptedVaultCaches(): Promise<void> {
  for (const key of [...cache.keys()]) {
    if (isVaultSwrCacheKey(key)) {
      cache.delete(key);
    }
  }
}

/** Test / diagnostics helper — SWR stores serialized string keys in the global cache. */
export function vaultSwrCacheHasEntry(key: Key): boolean {
  const [cacheKey] = serialize(key);
  return cache.get(cacheKey) !== undefined;
}

export function vaultCacheValueContainsPlaintext(value: unknown, needle: string): boolean {
  if (value == null) return false;
  try {
    return JSON.stringify(value).includes(needle);
  } catch {
    return false;
  }
}