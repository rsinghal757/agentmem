import type { VaultStorage } from "@/types/vault";
import type { VaultMarkdownSource } from "./vault-markdown-source";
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

export function createHostedVaultMarkdownSource(): VaultMarkdownSource {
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
      const readResponse = await fetch("/api/vault/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!readResponse.ok) {
        return null;
      }
      const readPayload = (await readResponse.json()) as { content?: string };
      return readPayload.content ?? null;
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