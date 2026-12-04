"use client";

import useSWR from "swr";
import type { VaultGraph } from "@/types/vault";
import { useVaultClient } from "@/hooks/useVaultClient";
import { vaultClientGraph } from "@/lib/vault/client/vault-client";

/** Hook to fetch the vault graph data */
export function useVaultGraph() {
  const { mode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading, mutate } = useSWR<VaultGraph>(
    userId ? ["vault-graph", vaultCacheKey] : null,
    () => vaultClientGraph(mode, userId!),
    { refreshInterval: 10000 },
  );

  return {
    nodes: data?.nodes || [],
    edges: data?.edges || [],
    isLoading,
    error,
    refresh: mutate,
  };
}