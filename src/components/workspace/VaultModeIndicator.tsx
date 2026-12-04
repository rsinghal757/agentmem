"use client";

import { useState } from "react";
import { Database, HardDrive, Loader2 } from "lucide-react";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { importHostedVaultIntoLocal } from "@/lib/vault/client/import-from-hosted";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  LOCAL_VAULT_AGENT_NOTICE,
  vaultModeLabel,
  type VaultPersistenceMode,
} from "@/lib/vault/client/mode";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function VaultModeIndicator() {
  const { mode, setMode, userId } = useVaultMode();
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);

  async function handleImport() {
    if (!userId || importing) return;
    setImporting(true);
    setImportMessage(null);
    try {
      const result = await importHostedVaultIntoLocal(
        userId,
        getClientVaultStorage(),
      );
      setImportMessage(
        `Copied ${result.imported} note${result.imported === 1 ? "" : "s"} into this browser` +
          (result.skipped ? ` (${result.skipped} skipped).` : "."),
      );
    } catch (error) {
      setImportMessage(
        error instanceof Error ? error.message : "Import failed.",
      );
    } finally {
      setImporting(false);
    }
  }

  function chooseMode(next: VaultPersistenceMode) {
    setMode(next);
    setImportMessage(null);
  }

  const Icon = mode === "local" ? HardDrive : Database;

  return (
    <div className="relative">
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
            aria-label="Close vault mode menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            className="absolute right-0 top-full z-50 mt-1 w-[min(92vw,18rem)] rounded-lg border border-border bg-card p-3 shadow-[var(--shadow-panel)]"
            role="dialog"
            aria-label="Vault storage mode"
          >
            <p className="text-[13px] font-medium text-[var(--text-strong)]">
              Where notes live
            </p>
            <p className="mt-1 text-[12px] leading-snug text-[var(--text-faint)]">
              Hosted mode uses your GizzNote database. Local mode keeps Markdown in
              this browser only.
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

            {mode === "local" ? (
              <div className="mt-3 border-t border-border pt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  disabled={!userId || importing}
                  onClick={() => void handleImport()}
                >
                  {importing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  Import from hosted vault
                </Button>
                <p className="mt-2 text-[11px] leading-snug text-[var(--text-faint)]">
                  One-way copy. Your hosted notes are never deleted.
                </p>
              </div>
            ) : null}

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