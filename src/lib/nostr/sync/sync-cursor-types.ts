/** Seconds subtracted from stored cursor when issuing relay `since` (clock skew + reorder). */
export const SYNC_CURSOR_OVERLAP_SECONDS = 120;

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