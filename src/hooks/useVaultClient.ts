"use client";

import { useMemo } from "react";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import {
  vaultClientDeleteFile,
  vaultClientListFiles,
  vaultClientReadFile,
  vaultClientWriteFile,
  type VaultWriteOptions,
} from "@/lib/vault/client/vault-client";

/** Bound vault CRUD helpers for the active persistence mode. */
export function useVaultClient() {
  const { mode, userId, vaultCacheKey } = useVaultMode();

  return useMemo(() => {
    const requireUserId = () => {
      if (!userId) {
        throw new Error("Sign in to use the vault.");
      }
      return userId;
    };

    return {
      mode,
      userId,
      vaultCacheKey,
      listFiles: (directory: string, recursive: boolean) =>
        vaultClientListFiles(mode, requireUserId(), directory, recursive),
      readFile: (path: string) =>
        vaultClientReadFile(mode, requireUserId(), path),
      writeFile: (path: string, content: string, options?: VaultWriteOptions) =>
        vaultClientWriteFile(mode, requireUserId(), path, content, options),
      deleteFile: (path: string) =>
        vaultClientDeleteFile(mode, requireUserId(), path),
    };
  }, [mode, userId, vaultCacheKey]);
}