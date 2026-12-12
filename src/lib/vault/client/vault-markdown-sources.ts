import type { VaultStorage } from "@/types/vault";
import { VaultLockedError } from "@/lib/crypto/vault-session";
import { VaultFileNotFoundError } from "@/lib/vault/errors";
import type { VaultMarkdownSource } from "./vault-markdown-source";
import { vaultClientReadFile } from "./vault-client";
import { getClientVaultStorage } from "./local-storage";

export function createLocalVaultMarkdownSource(userId: string): VaultMarkdownSource {
  const storage = getClientVaultStorage();
  return {
    async listMarkdownPaths() {
      const files = await storage.list(userId, "", true);
      return files.filter((path) => path.endsWith(".md"));
    },
    async readContent(path: string) {
      return storage.read(userId, path);
    },
  };
}

export function createHostedVaultMarkdownSource(userId: string): VaultMarkdownSource {
  return {
    async listMarkdownPaths() {
      const listResponse = await fetch("/api/vault/files?path=&recursive=true");
      if (!listResponse.ok) {
        const data = await listResponse.json().catch(() => ({}));
        throw new Error(
          (data as { error?: string }).error || "Could not list hosted vault files.",
        );
      }
      const listPayload = (await listResponse.json()) as { files?: string[] };
      return (listPayload.files || []).filter((path) => path.endsWith(".md"));
    },
    async readContent(path: string) {
      try {
        const file = await vaultClientReadFile("hosted", userId, path);
        return file.content;
      } catch (error) {
        if (error instanceof VaultLockedError) {
          throw new Error("Unlock vault encryption to export or import hosted notes");
        }
        if (error instanceof VaultFileNotFoundError) {
          return null;
        }
        throw error;
      }
    },
  };
}

export function createStorageVaultMarkdownSource(
  userId: string,
  storage: VaultStorage,
): VaultMarkdownSource {
  return {
    async listMarkdownPaths() {
      const files = await storage.list(userId, "", true);
      return files.filter((path) => path.endsWith(".md"));
    },
    async readContent(path: string) {
      return storage.read(userId, path);
    },
  };
}