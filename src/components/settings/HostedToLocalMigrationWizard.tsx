"use client";

import { useCallback, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import {
  formatImportHostedResult,
  importHostedVaultIntoLocal,
} from "@/lib/vault/client/import-from-hosted";
import { createHostedVaultMarkdownSource } from "@/lib/vault/client/vault-markdown-sources";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { revalidateVaultListCaches } from "@/lib/vault/client/revalidate-vault-swr";
import {
  formatMigrationSummary,
  previewHostedVaultMigration,
  type HostedMigrationPreview,
} from "@/lib/onboarding/migration-preview";

type WizardStep = "explain" | "preview" | "import" | "done";

export function HostedToLocalMigrationWizard() {
  const { mode, setMode, userId, vaultCacheKey } = useVaultMode();
  const [step, setStep] = useState<WizardStep>("explain");
  const [preview, setPreview] = useState<HostedMigrationPreview | null>(null);
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runPreview = useCallback(async () => {
    if (!userId) {
      setError("Sign in to read your hosted vault.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const hosted = createHostedVaultMarkdownSource(userId);
      const nextPreview = await previewHostedVaultMigration(hosted, 8);
      setPreview(nextPreview);
      setStep("preview");
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Preview failed.");
    } finally {
      setBusy(false);
    }
  }, [userId]);

  const runImport = useCallback(async () => {
    if (!userId) {
      return;
    }
    setBusy(true);
    setError(null);
    setStep("import");
    try {
      if (mode !== "local") {
        await setMode?.("local");
      }
      const hosted = createHostedVaultMarkdownSource(userId);
      const fileCount = preview?.markdownFileCount ?? (await previewHostedVaultMigration(hosted)).markdownFileCount;
      const result = await importHostedVaultIntoLocal(userId, getClientVaultStorage(), hosted);
      await revalidateVaultListCaches(vaultCacheKey);
      setSummaryMessage(
        `${formatMigrationSummary({ ...result, markdownFileCount: fileCount })}. ${formatImportHostedResult(result)} Hosted data on the server was not modified.`,
      );
      setStep("done");
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Import failed.");
      setStep("preview");
    } finally {
      setBusy(false);
    }
  }, [mode, preview?.markdownFileCount, setMode, userId, vaultCacheKey]);

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
        Hosted → local migration
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
        Copy your server-side Markdown into this browser&apos;s IndexedDB vault. Your hosted
        database is never deleted or overwritten.
      </p>

      {step === "explain" ? (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-[12px] text-[var(--text-muted)]">
          <li>You must be signed in with Clerk so we can prove vault ownership.</li>
          <li>Encrypted hosted notes require an unlocked vault key before export.</li>
          <li>Local notes with different content are kept; hosted copies use sibling paths.</li>
        </ul>
      ) : null}

      {step === "preview" && preview ? (
        <div className="mt-3 rounded-md border border-border bg-[var(--paper)]/60 px-3 py-2 text-[12px] text-[var(--text-muted)]">
          <p>
            <span className="font-medium text-[var(--text-strong)]">
              {preview.markdownFileCount}
            </span>{" "}
            markdown file(s) ready to import.
          </p>
          {preview.samplePaths.length > 0 ? (
            <ul className="mt-2 font-mono text-[11px] text-[var(--text-faint)]">
              {preview.samplePaths.map((path) => (
                <li key={path}>{path}</li>
              ))}
              {preview.markdownFileCount > preview.samplePaths.length ? (
                <li>…and {preview.markdownFileCount - preview.samplePaths.length} more</li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}

      {step === "import" ? (
        <p className="mt-3 flex items-center gap-2 text-[13px] text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Importing into local vault…
        </p>
      ) : null}

      {step === "done" && summaryMessage ? (
        <p className="mt-3 rounded-md border border-[color-mix(in_oklab,var(--brand),transparent_70%)] bg-[color-mix(in_oklab,var(--brand),transparent_92%)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-strong)]">
          {summaryMessage}
        </p>
      ) : null}

      {error ? (
        <p className="mt-3 text-[12px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {step === "explain" ? (
          <Button type="button" size="sm" disabled={busy || !userId} onClick={() => void runPreview()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Scan hosted vault
          </Button>
        ) : null}
        {step === "preview" ? (
          <>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setStep("explain")}>
              Back
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => void runImport()}>
              Import to local vault
            </Button>
          </>
        ) : null}
        {step === "done" ? (
          <Button type="button" size="sm" variant="outline" onClick={() => {
            setStep("explain");
            setPreview(null);
            setSummaryMessage(null);
          }}>
            Run again
          </Button>
        ) : null}
      </div>
    </section>
  );
}