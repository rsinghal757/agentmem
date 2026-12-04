"use client";

import useSWR from "swr";
import type { VaultSearchResult } from "@/types/vault";
import { useVaultClient } from "@/hooks/useVaultClient";
import { vaultClientSearch } from "@/lib/vault/client/vault-client";

/** Hook to search the vault */
export function useVaultSearch(
  query: string,
  mode: "fulltext" | "semantic" | "hybrid" = "fulltext",
  limit: number = 5,
) {
  const { mode: vaultMode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading } = useSWR(
    userId && query
      ? ["vault-search", vaultCacheKey, query, mode, limit]
      : null,
    () => vaultClientSearch(vaultMode, userId!, query, mode, limit),
    { dedupingInterval: 500 },
  );

  return {
    results: (data?.results as VaultSearchResult[]) || [],
    count: data?.count || 0,
    isLoading,
    error,
  };
}