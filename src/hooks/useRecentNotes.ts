"use client";

import useSWR from "swr";
import { useVaultClient } from "@/hooks/useVaultClient";
import { vaultClientRecentNotes } from "@/lib/vault/client/vault-client";

import type { RecentNote } from "@/lib/vault/client/recent-notes";

export type { RecentNote };

/** Hook listing the most recently touched notes in the vault */
export function useRecentNotes(limit = 8) {
  const { mode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading, mutate } = useSWR(
    userId ? ["vault-recent", vaultCacheKey, limit] : null,
    () => vaultClientRecentNotes(mode, userId!, limit),
    { refreshInterval: 10000 },
  );

  return {
    notes: (data?.notes as RecentNote[]) || [],
    isLoading,
    error,
    refresh: mutate,
  };
}