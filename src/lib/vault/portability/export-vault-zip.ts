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
};

export async function buildObsidianVaultZip(source: VaultMarkdownSource): Promise<Uint8Array> {
  const paths = (await source.listMarkdownPaths()).sort();
  const zipEntries: Zippable = {};
  const manifestFiles: VaultZipManifest["files"] = [];

  for (const path of paths) {
    const content = await source.readContent(path);
    if (content === null) {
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
  };

  zipEntries[AGENTMEM_EXPORT_MANIFEST_PATH] = strToU8(JSON.stringify(manifest, null, 2));

  return zipSync(zipEntries, { level: 6 });
}

export function vaultZipDownloadFilename(prefix = "gizznote-vault"): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `${prefix}-${stamp}.zip`;
}