"use client";

import useSWR from "swr";
import { useVaultClient } from "@/hooks/useVaultClient";
import { vaultClientBacklinks } from "@/lib/vault/client/vault-client";
import type { VaultGraphLinkRef } from "@/lib/vault/graph";

/** Hook to load inbound backlinks for a note path. */
export function useVaultBacklinks(path: string | null | undefined) {
  const { mode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading, mutate } = useSWR<VaultGraphLinkRef[]>(
    userId && path ? ["vault-backlinks", vaultCacheKey, path] : null,
    () => vaultClientBacklinks(mode, userId!, path!),
    { dedupingInterval: 1000 },
  );

  return {
    backlinks: data ?? [],
    isLoading,
    error,
    refresh: mutate,
  };
}
