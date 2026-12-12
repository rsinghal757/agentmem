"use client";

import useSWR from "swr";
import { useVaultClient } from "@/hooks/useVaultClient";
import {
  vaultClientListFiles,
  vaultClientReadFile,
} from "@/lib/vault/client/vault-client";

/** Hook to list vault files */
export function useVaultFiles(directory: string = "", recursive: boolean = true) {
  const { mode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading, mutate } = useSWR(
    userId ? ["vault-files", vaultCacheKey, directory, recursive] : null,
    () => vaultClientListFiles(mode, userId!, directory, recursive),
    { refreshInterval: 5000 },
  );

  return {
    files: (data?.files as string[]) || [],
    count: data?.count || 0,
    isLoading,
    error,
    refresh: mutate,
  };
}

/** Hook to read a specific vault file */
export function useVaultFile(path: string | null) {
  const { mode, userId, vaultCacheKey } = useVaultClient();

  const { data, error, isLoading, mutate } = useSWR(
    userId && path ? ["vault-file", vaultCacheKey, path] : null,
    () => vaultClientReadFile(mode, userId!, path!),
  );

  return {
    content: data?.content as string | undefined,
    frontmatter: data?.frontmatter,
    wikilinks: (data?.wikilinks as string[]) || [],
    wordCount: data?.wordCount || 0,
    noteId: data?.noteId ?? null,
    currentRevisionId: data?.currentRevisionId ?? null,
    isLoading,
    error,
    refresh: mutate,
  };
}