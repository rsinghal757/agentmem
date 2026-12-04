import { strToU8, zipSync, type Zippable } from "fflate";
import type { VaultMarkdownSource } from "@/lib/vault/client/vault-markdown-source";
import {
  AGENTMEM_EXPORT_MANIFEST_PATH,
  AGENTMEM_EXPORT_SCHEMA_VERSION,
} from "./limits";

export type VaultZipManifest = {
  schemaVersion: number;
  exportedAt: string;
  format: "obsidian-markdown-zip";
  files: Array<{ path: string; bytes: number }>;
  omittedPaths?: string[];
};

export type VaultZipExportResult = {
  zipBytes: Uint8Array;
  exportedCount: number;
  omittedPaths: string[];
};

export async function buildObsidianVaultZip(
  source: VaultMarkdownSource,
): Promise<VaultZipExportResult> {
  const paths = (await source.listMarkdownPaths()).sort();
  const zipEntries: Zippable = {};
  const manifestFiles: VaultZipManifest["files"] = [];
  const omittedPaths: string[] = [];

  for (const path of paths) {
    const content = await source.readContent(path);
    if (content === null) {
      omittedPaths.push(path);
      continue;
    }
    const bytes = strToU8(content);
    zipEntries[path] = bytes;
    manifestFiles.push({ path, bytes: bytes.byteLength });
  }

  const manifest: VaultZipManifest = {
    schemaVersion: AGENTMEM_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    format: "obsidian-markdown-zip",
    files: manifestFiles,
    ...(omittedPaths.length > 0 ? { omittedPaths } : {}),
  };

  zipEntries[AGENTMEM_EXPORT_MANIFEST_PATH] = strToU8(JSON.stringify(manifest, null, 2));

  return {
    zipBytes: zipSync(zipEntries, { level: 6 }),
    exportedCount: manifestFiles.length,
    omittedPaths,
  };
}

export function formatVaultZipExportMessage(result: VaultZipExportResult): string {
  const size = result.zipBytes.byteLength.toLocaleString();
  if (result.omittedPaths.length === 0) {
    return `Exported ${result.exportedCount} notes (${size} bytes) as Markdown ZIP.`;
  }
  const sample = result.omittedPaths.slice(0, 3).join(", ");
  const more =
    result.omittedPaths.length > 3 ? ` (+${result.omittedPaths.length - 3} more)` : "";
  return `Partial export: ${result.exportedCount} notes (${size} bytes). Could not read: ${sample}${more}.`;
}

export function vaultZipDownloadFilename(prefix = "gizznote-vault"): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${prefix}-${stamp}.zip`;
}