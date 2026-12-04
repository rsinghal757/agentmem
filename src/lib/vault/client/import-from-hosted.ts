import type { VaultStorage } from "@/types/vault";
import type { VaultMarkdownSource } from "./vault-markdown-source";
import {
  importMarkdownIntoVault,
  formatImportMarkdownResult,
  type ImportMarkdownResult,
} from "./import-markdown";
import { createHostedVaultMarkdownSource } from "./vault-markdown-sources";

export type ImportHostedResult = ImportMarkdownResult;

/** @deprecated Use {@link VaultMarkdownSource} */
export type HostedVaultReader = VaultMarkdownSource;

/**
 * One-way copy of hosted vault markdown into local storage.
 * Never deletes or modifies server data. Never overwrites differing local notes.
 */
export async function importHostedVaultIntoLocal(
  userId: string,
  local: VaultStorage,
  hosted: VaultMarkdownSource = createHostedVaultMarkdownSource(userId),
): Promise<ImportHostedResult> {
  const files = await hosted.listMarkdownPaths();
  const entries: Array<{ path: string; content: string }> = [];

  for (const path of files) {
    const hostedContent = await hosted.readContent(path);
    if (hostedContent === null) {
      continue;
    }
    entries.push({ path, content: hostedContent });
  }

  return importMarkdownIntoVault(userId, local, entries);
}

export function formatImportHostedResult(result: ImportHostedResult): string {
  return formatImportMarkdownResult(result, "hosted");
}