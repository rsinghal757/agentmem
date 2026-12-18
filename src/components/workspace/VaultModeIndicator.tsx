"use client";

import { useRef, useState, type InputHTMLAttributes } from "react";
import { Database, HardDrive, Loader2 } from "lucide-react";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import {
  formatImportHostedResult,
  importHostedVaultIntoLocal,
} from "@/lib/vault/client/import-from-hosted";
import { runFileInputImport } from "@/lib/vault/client/file-input-import";
import { formatImportMarkdownResult } from "@/lib/vault/client/import-markdown";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  LOCAL_VAULT_AGENT_NOTICE,
  vaultModeLabel,
  type VaultPersistenceMode,
} from "@/lib/vault/client/mode";
import {
  createHostedVaultMarkdownSource,
  createLocalVaultMarkdownSource,
} from "@/lib/vault/client/vault-markdown-sources";
import {
  buildObsidianVaultZip,
  formatVaultZipExportMessage,
  vaultZipDownloadFilename,
} from "@/lib/vault/portability/export-vault-zip";
import { downloadBytes } from "@/lib/vault/portability/download";
import { revalidateVaultListCaches } from "@/lib/vault/client/revalidate-vault-swr";
import {
  importMarkdownFolderIntoVault,
  importMarkdownZipIntoVault,
  VaultImportValidationError,
} from "@/lib/vault/portability/import-zip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function VaultModeIndicator() {
  const { mode, setMode, userId, vaultCacheKey } = useVaultMode();
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  async function handleHostedImport() {
    if (!userId || importing) return;
    // Guests / signed-out cannot authorize hosted vault reads (401).
    const { isAccountlessLocalGuestUserId } = await import(
      "@/lib/account/local-guest-identity"
    );
    if (isAccountlessLocalGuestUserId(userId)) {
      setImportMessage(
        "Sign in to import from the hosted vault. Your local notes stay on this device.",
      );
      return;
    }
    setImporting(true);
    setImportMessage(null);
    try {
      const result = await importHostedVaultIntoLocal(userId, getClientVaultStorage());
      setImportMessage(formatImportHostedResult(result));
      await revalidateVaultListCaches(vaultCacheKey);
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  }

  async function handleExportZip() {
    if (!userId || exporting) return;
    setExporting(true);
    setImportMessage(null);
    try {
      const source =
        mode === "local"
          ? createLocalVaultMarkdownSource(userId)
          : createHostedVaultMarkdownSource(userId);
      const exportResult = await buildObsidianVaultZip(source);
      downloadBytes(exportResult.zipBytes, vaultZipDownloadFilename(), "application/zip");
      setImportMessage(formatVaultZipExportMessage(exportResult));
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  }

  async function handleZipFile(file: File) {
    if (!userId || importing) return;
    setImporting(true);
    setImportMessage(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await importMarkdownZipIntoVault(
        userId,
        getClientVaultStorage(),
        bytes,
      );
      setImportMessage(formatImportMarkdownResult(result));
      await revalidateVaultListCaches(vaultCacheKey);
    } catch (error) {
      if (error instanceof VaultImportValidationError) {
        setImportMessage(error.message);
      } else {
        setImportMessage(error instanceof Error ? error.message : "Import failed.");
      }
    } finally {
      setImporting(false);
    }
  }

  async function handleFolderFiles(files: File[]) {
    if (!userId || importing || files.length === 0) return;
    setImporting(true);
    setImportMessage(null);
    try {
      const result = await importMarkdownFolderIntoVault(
        userId,
        getClientVaultStorage(),
        files,
      );
      setImportMessage(formatImportMarkdownResult(result));
      await revalidateVaultListCaches(vaultCacheKey);
    } catch (error) {
      if (error instanceof VaultImportValidationError) {
        setImportMessage(error.message);
      } else {
        setImportMessage(error instanceof Error ? error.message : "Import failed.");
      }
    } finally {
      setImporting(false);
    }
  }

  function chooseMode(next: VaultPersistenceMode) {
    void setMode?.(next).then(() => setImportMessage(null));
  }

  const Icon = mode === "local" ? HardDrive : Database;
  const busy = importing || exporting;

  return (
    <div className="relative">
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

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="gap-1.5 text-[12px] text-[var(--text-faint)]"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        title={vaultModeLabel(mode)}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
        <span className="hidden sm:inline">{mode === "local" ? "Local" : "Hosted"}</span>
      </Button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="Close vault settings"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            className="absolute right-0 top-full z-50 mt-1 w-[min(92vw,20rem)] rounded-lg border border-border bg-card p-3 shadow-[var(--shadow-panel)]"
            role="dialog"
            aria-label="Vault storage and portability"
          >
            <p className="text-[13px] font-medium text-[var(--text-strong)]">
              Vault & portability
            </p>
            <p className="mt-1 text-[12px] leading-snug text-[var(--text-faint)]">
              Hosted mode uses your GizzNote database. Local mode keeps Markdown in
              this browser only.{" "}
              <a
                href="/settings/portability"
                className="text-[var(--brand-deep)] underline-offset-2 hover:underline"
              >
                Portability settings
              </a>
            </p>

            <div className="mt-3 flex flex-col gap-1">
              <ModeOption
                active={mode === "hosted"}
                label="Hosted (default)"
                description="PostgreSQL on the server"
                onSelect={() => chooseMode("hosted")}
              />
              <ModeOption
                active={mode === "local"}
                label="Local vault"
                description="IndexedDB in this browser"
                onSelect={() => chooseMode("local")}
              />
            </div>

            {mode === "local" ? (
              <p className="mt-3 rounded-md border border-border bg-[var(--paper)]/80 px-2.5 py-2 text-[11px] leading-snug text-[var(--text-faint)]">
                {LOCAL_VAULT_AGENT_NOTICE}
              </p>
            ) : null}

            <div className="mt-3 space-y-2 border-t border-border pt-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-faint)]">
                Markdown portability
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                disabled={!userId || busy}
                onClick={() => void handleExportZip()}
              >
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Export Obsidian ZIP
              </Button>
              <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                Folders, frontmatter, and wikilinks preserved. Works offline in local
                mode.
              </p>

              {mode === "local" ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={!userId || busy}
                    onClick={() => zipInputRef.current?.click()}
                  >
                    {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    Import Markdown ZIP
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={!userId || busy}
                    onClick={() => folderInputRef.current?.click()}
                  >
                    Import Markdown folder
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    disabled={!userId || busy}
                    onClick={() => void handleHostedImport()}
                  >
                    Import from hosted vault
                  </Button>
                  <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                    Imports never overwrite differing local notes. Hosted copy paths
                    resolve conflicts like the one-way hosted import.
                  </p>
                </>
              ) : null}
            </div>

            {importMessage ? (
              <p className="mt-2 text-[11px] text-[var(--text-faint)]">{importMessage}</p>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function ModeOption({
  active,
  label,
  description,
  onSelect,
}: {
  active: boolean;
  label: string;
  description: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "rounded-md border px-2.5 py-2 text-left transition-colors",
        active
          ? "border-[var(--text-strong)]/30 bg-[var(--paper)]"
          : "border-transparent hover:bg-[var(--paper)]/60",
      )}
    >
      <span className="block text-[12px] font-medium text-[var(--text-strong)]">
        {label}
      </span>
      <span className="block text-[11px] text-[var(--text-faint)]">{description}</span>
    </button>
  );
}