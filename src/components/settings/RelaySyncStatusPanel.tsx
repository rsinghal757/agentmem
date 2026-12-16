"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  readRelaySyncRuntimeSnapshot,
  subscribeRelaySyncRuntime,
  type RelaySyncRuntimeSnapshotV1,
} from "@/lib/nostr/sync/sync-runtime-state";
import { runClientRelaySyncNow } from "@/lib/vault/client/relay-sync-lifecycle";
import { ConflictResolutionPanel } from "@/components/settings/ConflictResolutionPanel";
import { resolveAccountLocalStorageDriver } from "@/lib/account/resolve-account-storage";
import {
  DEFAULT_RELAY_SETTINGS,
  readLocalRelaySettings,
  subscribeLocalRelaySettings,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";

export function isRelaySyncStatusPanelVisible(settings: RelaySettingsV1): boolean {
  return settings.syncEnabled && settings.relayUrls.length > 0;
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
      if (snapshot.completenessAmbiguous) {
        return snapshot.pendingOutboxCount > 0
          ? "Partial sync (completeness unverified, outbox pending)"
          : "Partial sync (relay completeness unverified)";
      }
      return snapshot.pendingOutboxCount > 0 ? "Idle (outbox pending)" : "Synced";
  }
}

export type RelaySyncStatusPanelProps = {
  /** When provided (e.g. from settings parent), visibility tracks live relay settings. */
  settings?: RelaySettingsV1;
};

export function RelaySyncStatusPanel({ settings: controlledSettings }: RelaySyncStatusPanelProps) {
  const [snapshot, setSnapshot] = useState(readRelaySyncRuntimeSnapshot);
  const [busy, setBusy] = useState(false);
  const [localSettings, setLocalSettings] = useState<RelaySettingsV1>(() => {
    const driver = resolveAccountLocalStorageDriver();
    return driver ? readLocalRelaySettings(driver) : { ...DEFAULT_RELAY_SETTINGS };
  });

  useEffect(() => subscribeRelaySyncRuntime(setSnapshot), []);

  useEffect(() => {
    if (controlledSettings) return;
    const sync = () => {
      const driver = resolveAccountLocalStorageDriver();
      setLocalSettings(driver ? readLocalRelaySettings(driver) : { ...DEFAULT_RELAY_SETTINGS });
    };
    sync();
    return subscribeLocalRelaySettings((next) => setLocalSettings(next));
  }, [controlledSettings]);

  const settings = controlledSettings ?? localSettings;
  const settingsVisible = useMemo(() => isRelaySyncStatusPanelVisible(settings), [settings]);

  if (!settingsVisible) return null;

  const lastSynced =
    snapshot.lastSyncedAt != null
      ? new Date(snapshot.lastSyncedAt).toLocaleString()
      : "Not yet";

  return (
    <div
      className="rounded-md border border-border/60 bg-muted/30 p-3 text-sm space-y-2"
      data-testid="relay-sync-status-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Multi-device sync</p>
          <p className="text-muted-foreground">{formatPhase(snapshot, settings.syncEnabled)}</p>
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
            <dt>Archived branches</dt>
            <dd data-testid="archived-branch-badge">
              {snapshot.archivedBranchCount} across {snapshot.affectedNoteIds.length} note(s) —
              resolve below
            </dd>
          </div>
        ) : null}
        {snapshot.decryptFailureCount > 0 ? (
          <div className="sm:col-span-2">
            <dt>Decrypt failures</dt>
            <dd className="text-amber-700 dark:text-amber-400" data-testid="decrypt-failure-badge">
              {snapshot.decryptFailureCount} revision event(s) could not be decrypted — sync cursor
              was not advanced past them
            </dd>
          </div>
        ) : null}
        {snapshot.completenessAmbiguous ? (
          <div className="sm:col-span-2">
            <dt>Completeness</dt>
            <dd
              className="text-amber-700 dark:text-amber-400"
              data-testid="relay-completeness-ambiguous"
            >
              Relay pull was soft-ambiguous (possible silent REQ cap). Applied events stay usable;
              complete-sync watermarks were not advanced and reconciliation remains eligible.
            </dd>
          </div>
        ) : null}
      </dl>
      {snapshot.archivedBranchCount > 0 ? (
        <ConflictResolutionPanel
          onResolved={() => {
            void runClientRelaySyncNow().catch(() => undefined);
          }}
        />
      ) : null}
      {snapshot.lastError ? (
        <p className="text-xs text-destructive">{snapshot.lastError}</p>
      ) : null}
    </div>
  );
}