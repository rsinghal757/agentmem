import type { VaultStorage } from "@/types/vault";
import { resolveHostedCopyDestination } from "./import-conflict-path";

export type ImportHostedResult = {
  imported: number;
  skipped: number;
  conflicted: number;
};

export type HostedVaultReader = {
  listMarkdownPaths: () => Promise<string[]>;
  readContent: (path: string) => Promise<string | null>;
};

/**
 * One-way copy of hosted vault markdown into local storage.
 * Never deletes or modifies server data. Never overwrites differing local notes.
 */
export async function importHostedVaultIntoLocal(
  userId: string,
  local: VaultStorage,
  hosted: HostedVaultReader = createFetchHostedVaultReader(),
): Promise<ImportHostedResult> {
  const files = await hosted.listMarkdownPaths();
  const result: ImportHostedResult = { imported: 0, skipped: 0, conflicted: 0 };

  for (const path of files) {
    const hostedContent = await hosted.readContent(path);
    if (hostedContent === null) {
      result.skipped += 1;
      continue;
    }

    const localContent = await local.read(userId, path);

    if (localContent === null) {
      await local.write(userId, path, hostedContent);
      result.imported += 1;
      continue;
    }

    if (localContent === hostedContent) {
      result.skipped += 1;
      continue;
    }

    const conflictPath = await resolveHostedCopyDestination(
      local,
      userId,
      path,
      hostedContent,
    );

    if (conflictPath === null) {
      result.skipped += 1;
      continue;
    }

    await local.write(userId, conflictPath, hostedContent);
    result.conflicted += 1;
  }

  return result;
}

function createFetchHostedVaultReader(): HostedVaultReader {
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
      return (listPayload.files || []).filter((p) => p.endsWith(".md"));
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

export function formatImportHostedResult(result: ImportHostedResult): string {
  const parts: string[] = [];
  parts.push(
    `${result.imported} new`,
    `${result.skipped} unchanged`,
    `${result.conflicted} hosted cop${result.conflicted === 1 ? "y" : "ies"}`,
  );
  return `Import: ${parts.join(", ")}. Local edits were not overwritten.`;
}