import type { ImportMarkdownResult } from "@/lib/vault/client/import-markdown";
import type { VaultMarkdownSource } from "@/lib/vault/client/vault-markdown-source";

export type HostedMigrationPreview = {
  markdownFileCount: number;
  samplePaths: string[];
};

export type HostedMigrationSummary = ImportMarkdownResult & {
  markdownFileCount: number;
};

/**
 * Read-only inventory of hosted markdown before a local import.
 */
export async function previewHostedVaultMigration(
  hosted: VaultMarkdownSource,
  sampleLimit = 5,
): Promise<HostedMigrationPreview> {
  const paths = await hosted.listMarkdownPaths();
  const sorted = [...paths].sort((a, b) => a.localeCompare(b));
  return {
    markdownFileCount: sorted.length,
    samplePaths: sorted.slice(0, sampleLimit),
  };
}

export function formatMigrationSummary(summary: HostedMigrationSummary): string {
  const parts = [
    `${summary.markdownFileCount} hosted markdown file(s) scanned`,
    `${summary.imported} imported`,
    `${summary.skipped} unchanged`,
    `${summary.conflicted} imported alongside local (conflict paths)`,
  ];
  if (summary.unresolved > 0) {
    parts.push(`${summary.unresolved} unresolved path conflicts`);
  }
  return parts.join(" · ");
}