import type { VaultStorage } from "@/types/vault";
import { resolveHostedCopyDestination } from "./import-conflict-path";

export type ImportMarkdownResult = {
  imported: number;
  skipped: number;
  conflicted: number;
  /** Incoming note differed locally but no unused conflict path could be allocated. */
  unresolved: number;
};

export type MarkdownImportEntry = {
  path: string;
  content: string;
};

/**
 * Merge external markdown into a vault without overwriting differing local notes.
 * Reuses the hosted-copy conflict path resolver from PR 04.
 */
export async function importMarkdownIntoVault(
  userId: string,
  local: VaultStorage,
  entries: MarkdownImportEntry[],
): Promise<ImportMarkdownResult> {
  const result: ImportMarkdownResult = {
    imported: 0,
    skipped: 0,
    conflicted: 0,
    unresolved: 0,
  };

  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));

  for (const { path, content } of sorted) {
    const localContent = await local.read(userId, path);

    if (localContent === null) {
      await local.write(userId, path, content);
      result.imported += 1;
      continue;
    }

    if (localContent === content) {
      result.skipped += 1;
      continue;
    }

    const destination = await resolveHostedCopyDestination(
      local,
      userId,
      path,
      content,
    );

    if (destination.action === "skip") {
      if (destination.reason === "already_imported") {
        result.skipped += 1;
      } else {
        result.unresolved += 1;
      }
      continue;
    }

    await local.write(userId, destination.path, content);
    result.conflicted += 1;
  }

  return result;
}

export function formatImportMarkdownResult(
  result: ImportMarkdownResult,
  conflictLabel: "imported" | "hosted" = "imported",
): string {
  const parts: string[] = [];
  parts.push(
    `${result.imported} new`,
    `${result.skipped} unchanged`,
    `${result.conflicted} ${conflictLabel} cop${result.conflicted === 1 ? "y" : "ies"}`,
  );
  if (result.unresolved > 0) {
    parts.push(`${result.unresolved} could not save safely`);
  }
  return `Import: ${parts.join(", ")}. Local edits were not overwritten.`;
}