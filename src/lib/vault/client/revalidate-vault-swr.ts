import { mutate } from "swr";

/** SWR key prefixes that list or summarize vault notes for the active cache segment. */
const VAULT_LIST_SWR_PREFIXES = ["vault-files", "vault-recent", "vault-graph"] as const;

export function isVaultListSwrKey(key: unknown, vaultCacheKey: string): boolean {
  if (!Array.isArray(key) || key.length < 2) {
    return false;
  }
  const [scope, cacheKey] = key;
  if (cacheKey !== vaultCacheKey) {
    return false;
  }
  return (VAULT_LIST_SWR_PREFIXES as readonly string[]).includes(String(scope));
}

/** Revalidate note list rails and related vault summaries after local import. */
export async function revalidateVaultListCaches(vaultCacheKey: string): Promise<void> {
  await mutate(
    (key) => isVaultListSwrKey(key, vaultCacheKey),
    undefined,
    { revalidate: true },
  );
}