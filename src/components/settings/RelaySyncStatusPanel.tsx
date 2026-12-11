"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  readRelaySyncRuntimeSnapshot,
  subscribeRelaySyncRuntime,
  type RelaySyncRuntimeSnapshotV1,
} from "@/lib/nostr/sync/sync-runtime-state";
import { runClientRelaySyncNow } from "@/lib/vault/client/relay-sync-lifecycle";
import { readLocalRelaySettings } from "@/lib/nostr/relay/relay-settings";

function readInitialRelayUiState(): { syncEnabled: boolean; visible: boolean } {
  if (typeof globalThis.localStorage === "undefined") {
    return { syncEnabled: false, visible: false };
  }
  const settings = readLocalRelaySettings(globalThis.localStorage);
  return {
    syncEnabled: settings.syncEnabled,
    visible: settings.syncEnabled && settings.relayUrls.length > 0,
  };
}

function formatPhase(snapshot: RelaySyncRuntimeSnapshotV1, syncEnabled: boolean): string {
  if (!syncEnabled) return "Sync disabled";
  switch (snapshot.phase) {
    case "syncing":
      return snapshot.pendingOutboxCount > 0 ? "Syncing (outbox pending)" : "Syncing";
    case "offline":
      return "Offline";
    case "error":
      return "Error";
    default:
      return snapshot.pendingOutboxCount > 0 ? "Idle (outbox pending)" : "Synced";
  }
}

export function RelaySyncStatusPanel() {
  const initialRelayUi = readInitialRelayUiState();
  const [snapshot, setSnapshot] = useState(readRelaySyncRuntimeSnapshot);
  const [busy, setBusy] = useState(false);
  const [syncEnabled] = useState(initialRelayUi.syncEnabled);
  const [settingsVisible] = useState(initialRelayUi.visible);

  useEffect(() => subscribeRelaySyncRuntime(setSnapshot), []);

  if (!settingsVisible) return null;

  const lastSynced =
    snapshot.lastSyncedAt != null
      ? new Date(snapshot.lastSyncedAt).toLocaleString()
      : "Not yet";

  return (
    <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Multi-device sync</p>
          <p className="text-muted-foreground">{formatPhase(snapshot, syncEnabled)}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || snapshot.phase === "offline"}
          onClick={() => {
            setBusy(true);
            void runClientRelaySyncNow()
              .catch(() => undefined)
              .finally(() => setBusy(false));
          }}
        >
          Sync now
        </Button>
      </div>
      <dl className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
        <div>
          <dt>Last synced</dt>
          <dd>{lastSynced}</dd>
        </div>
        <div>
          <dt>Outbox pending</dt>
          <dd>{snapshot.pendingOutboxCount}</dd>
        </div>
        {snapshot.archivedBranchCount > 0 ? (
          <div className="sm:col-span-2">
            <dt>Archived branches (PR 11)</dt>
            <dd>
              {snapshot.archivedBranchCount} across {snapshot.affectedNoteIds.length} note(s)
            </dd>
          </div>
        ) : null}
      </dl>
      {snapshot.lastError ? (
        <p className="text-xs text-destructive">{snapshot.lastError}</p>
      ) : null}
    </div>
  );
}