"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  buildObsidianVaultZip,
  formatVaultZipExportMessage,
  vaultZipDownloadFilename,
} from "@/lib/vault/portability/export-vault-zip";
import { createLocalVaultMarkdownSource } from "@/lib/vault/client/vault-markdown-sources";
import { downloadBytes } from "@/lib/vault/portability/download";
import {
  listFailedOutboxEntries,
  retryFailedOutboxEntries,
} from "@/lib/nostr/sync/sync-recovery";
import { runClientRelaySyncNow } from "@/lib/vault/client/relay-sync-lifecycle";
import { resolveAccountLocalStorageDriver } from "@/lib/account/resolve-account-storage";
import { ensurePersistedNostrSignerLoaded } from "@/lib/nostr/signer";
import { resolveClientRelaySyncContext } from "@/lib/vault/client/relay-sync-context";
import { resetRelayHydrationCursors } from "@/lib/nostr/sync/sync-recovery";
import { readLocalRelaySettings } from "@/lib/nostr/relay/relay-settings";
import { readLocalVaultId } from "@/lib/nostr/relay/local-vault-id";

export function VaultRecoveryPanel() {
  const { userId, mode } = useVaultMode();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!userId || mode !== "local") return null;

  return (
    <section
      className="rounded-lg border border-border bg-card p-4 space-y-3"
      data-testid="vault-recovery-panel"
    >
      <div>
        <h2 className="text-base font-medium">Vault &amp; sync recovery</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Export backups, rebuild from relays, or retry failed outbox deliveries. Passphrase recovery
          remains local-only — keys never leave this device.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void (async () => {
              const source = createLocalVaultMarkdownSource(userId);
              const result = await buildObsidianVaultZip(source);
              downloadBytes(result.zipBytes, vaultZipDownloadFilename("recovery"), "application/zip");
              setMessage(formatVaultZipExportMessage(result));
            })()
              .catch((e) => setMessage(e instanceof Error ? e.message : "Export failed"))
              .finally(() => setBusy(false));
          }}
        >
          Export Markdown backup
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void (async () => {
              await ensurePersistedNostrSignerLoaded(userId);
              const ctx = resolveClientRelaySyncContext();
              if (!ctx) throw new Error("Sync not configured");
              const driver = resolveAccountLocalStorageDriver(userId);
              const vaultId = driver ? readLocalVaultId(driver) : null;
              if (!vaultId) throw new Error("Vault identity not ready — connect Nostr signer");
              await resetRelayHydrationCursors({
                userId: ctx.userId,
                vaultId,
              });
              await runClientRelaySyncNow();
              setMessage("Relay cursors reset; full re-hydration sync started.");
            })()
              .catch((e) => setMessage(e instanceof Error ? e.message : "Rebuild failed"))
              .finally(() => setBusy(false));
          }}
        >
          Rebuild from relays
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void (async () => {
              const failed = await listFailedOutboxEntries(userId);
              const retried = await retryFailedOutboxEntries(userId);
              const driver = resolveAccountLocalStorageDriver(userId);
              const settings = driver ? readLocalRelaySettings(driver) : null;
              if (settings?.syncEnabled) await runClientRelaySyncNow();
              setMessage(
                `Outbox: ${failed.length} failed entr${failed.length === 1 ? "y" : "ies"}; retried ${retried}.`,
              );
            })()
              .catch((e) => setMessage(e instanceof Error ? e.message : "Outbox retry failed"))
              .finally(() => setBusy(false));
          }}
        >
          Retry failed outbox
        </Button>
      </div>
      {message ? <p className="text-xs text-muted-foreground">{message}</p> : null}
      <p className="text-xs text-muted-foreground">
        Storage adapter: {getClientVaultStorage().constructor.name}
      </p>
    </section>
  );
}