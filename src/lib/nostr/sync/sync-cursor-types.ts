/** Seconds subtracted from stored cursor when issuing relay `since` (clock skew + reorder). */
export const SYNC_CURSOR_OVERLAP_SECONDS = 120;

/** Periodic full-history pull interval (offline edits use revision timestamps, not publish time). */
export const SYNC_FULL_RECONCILE_INTERVAL_MS = 24 * 60 * 60 * 1000;

let reconcileIntervalOverrideMs: number | null = null;

export function setSyncFullReconcileIntervalForTests(ms: number | null): void {
  reconcileIntervalOverrideMs = ms;
}

export function effectiveSyncFullReconcileIntervalMs(): number {
  return reconcileIntervalOverrideMs ?? SYNC_FULL_RECONCILE_INTERVAL_MS;
}

export type SyncVaultReconcileMetaV1 = {
  key: string;
  userId: string;
  vaultId: string;
  kind: "vault_reconcile_meta";
  lastFullReconciliationAt: number;
  updatedAt: number;
};

export function vaultReconcileMetaKey(userId: string, vaultId: string): string {
  return `${userId}\0vault_reconcile_meta\0${vaultId}`;
}

export function isFullReconciliationDue(
  meta: SyncVaultReconcileMetaV1 | null,
  nowMs = Date.now(),
): boolean {
  if (!meta) return true;
  return nowMs - meta.lastFullReconciliationAt >= effectiveSyncFullReconcileIntervalMs();
}

export type SyncCursorRecordV1 = {
  key: string;
  userId: string;
  vaultId: string;
  relayUrl: string;
  /** Greatest Nostr `created_at` (unix seconds) applied from this relay. */
  lastSeenCreatedAt: number;
  /** First full-history pull completed for this relay (cold start / new device). */
  hydrated: boolean;
  updatedAt: number;
};

export function syncCursorRecordKey(
  userId: string,
  vaultId: string,
  relayUrl: string,
): string {
  return `${userId}\0sync_cursor\0${vaultId}\0${relayUrl}`;
}

export function sinceFromSyncCursor(cursor: SyncCursorRecordV1 | null): number | undefined {
  if (!cursor?.hydrated) return undefined;
  return Math.max(0, cursor.lastSeenCreatedAt - SYNC_CURSOR_OVERLAP_SECONDS);
}