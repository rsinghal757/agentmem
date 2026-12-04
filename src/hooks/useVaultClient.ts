"use client";

import { useMemo } from "react";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import {
  vaultClientDeleteFile,
  vaultClientListFiles,
  vaultClientReadFile,
  vaultClientWriteFile,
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
      writeFile: (path: string, content: string) =>
        vaultClientWriteFile(mode, requireUserId(), path, content),
      deleteFile: (path: string) =>
        vaultClientDeleteFile(mode, requireUserId(), path),
    };
  }, [mode, userId, vaultCacheKey]);
}