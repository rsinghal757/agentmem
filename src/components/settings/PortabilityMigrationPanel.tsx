"use client";

import { useRef, useState, type InputHTMLAttributes } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { runFileInputImport } from "@/lib/vault/client/file-input-import";
import { formatImportMarkdownResult } from "@/lib/vault/client/import-markdown";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  createHostedVaultMarkdownSource,
  createLocalVaultMarkdownSource,
} from "@/lib/vault/client/vault-markdown-sources";
import { revalidateVaultListCaches } from "@/lib/vault/client/revalidate-vault-swr";
import {
  buildObsidianVaultZip,
  formatVaultZipExportMessage,
  vaultZipDownloadFilename,
} from "@/lib/vault/portability/export-vault-zip";
import { downloadBytes } from "@/lib/vault/portability/download";
import {
  importMarkdownFolderIntoVault,
  importMarkdownZipIntoVault,
  VaultImportValidationError,
} from "@/lib/vault/portability/import-zip";
import { HostedToLocalMigrationWizard } from "./HostedToLocalMigrationWizard";

export function PortabilityMigrationPanel() {
  const { mode, userId, vaultCacheKey } = useVaultMode();
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  async function handleExportZip() {
    if (!userId || exporting) return;
    setExporting(true);
    setMessage(null);
    try {
      const source =
        mode === "local"
          ? createLocalVaultMarkdownSource(userId)
          : createHostedVaultMarkdownSource(userId);
      const exportResult = await buildObsidianVaultZip(source);
      downloadBytes(exportResult.zipBytes, vaultZipDownloadFilename(), "application/zip");
      setMessage(formatVaultZipExportMessage(exportResult));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  }

  async function handleZipFile(file: File) {
    if (!userId || importing || mode !== "local") return;
    setImporting(true);
    setMessage(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await importMarkdownZipIntoVault(userId, getClientVaultStorage(), bytes);
      setMessage(formatImportMarkdownResult(result));
      await revalidateVaultListCaches(vaultCacheKey);
    } catch (error) {
      if (error instanceof VaultImportValidationError) {
        setMessage(error.message);
      } else {
        setMessage(error instanceof Error ? error.message : "Import failed.");
      }
    } finally {
      setImporting(false);
    }
  }

  async function handleFolderFiles(files: File[]) {
    if (!userId || importing || mode !== "local" || files.length === 0) return;
    setImporting(true);
    setMessage(null);
    try {
      const result = await importMarkdownFolderIntoVault(userId, getClientVaultStorage(), files);
      setMessage(formatImportMarkdownResult(result));
      await revalidateVaultListCaches(vaultCacheKey);
    } catch (error) {
      if (error instanceof VaultImportValidationError) {
        setMessage(error.message);
      } else {
        setMessage(error instanceof Error ? error.message : "Import failed.");
      }
    } finally {
      setImporting(false);
    }
  }

  const busy = importing || exporting;

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-[15px] font-medium text-[var(--text-strong)]">Markdown backup</h2>
        <p className="mt-1 text-[13px] text-[var(--text-muted)]">
          Export an Obsidian-compatible ZIP from your current workspace mode ({mode}). Folders,
          frontmatter, and wikilinks are preserved.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          disabled={!userId || busy}
          onClick={() => void handleExportZip()}
        >
          {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Export Markdown ZIP
        </Button>
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-[15px] font-medium text-[var(--text-strong)]">Import into local vault</h2>
        <p className="mt-1 text-[13px] text-[var(--text-muted)]">
          Bring Obsidian or plain Markdown into IndexedDB. Switch to local mode first if you are
          still on hosted storage.
        </p>
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip"
          className="sr-only"
          onChange={(event) => {
            void runFileInputImport(event.target, async ([file]) => {
              await handleZipFile(file);
            });
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          className="sr-only"
          multiple
          {...({
            webkitdirectory: "",
          } as InputHTMLAttributes<HTMLInputElement>)}
          onChange={(event) => {
            void runFileInputImport(event.target, handleFolderFiles);
          }}
        />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!userId || busy || mode !== "local"}
            onClick={() => zipInputRef.current?.click()}
          >
            Import ZIP
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!userId || busy || mode !== "local"}
            onClick={() => folderInputRef.current?.click()}
          >
            Import folder
          </Button>
        </div>
      </section>

      <HostedToLocalMigrationWizard />

      {message ? (
        <p className="text-[12px] leading-relaxed text-[var(--text-faint)]" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}