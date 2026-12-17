import type { SyncOutboxStorage } from "./outbox-storage";
import {
  patchRelaySyncRuntime,
  readRelaySyncRuntimeSnapshot,
} from "./sync-runtime-state";
import { OUTBOX_PUBLISHING_LEASE_MS } from "./outbox-types";

export async function countPendingOutboxEntriesForStorage(
  userId: string,
  outbox: SyncOutboxStorage,
): Promise<number> {
  const rows = await outbox.listAllEntriesForUser(userId);
  return rows.filter((row) => row.status !== "published").length;
}

/**
 * Keep RelaySyncStatusPanel in sync after outbox-only flushes (write-path /
 * retry). Without this, a successful publish left phase=`syncing` and
 * pendingOutboxCount>0 until the next full cycle — syncNow hung on
 * `outbox=1 phase=Syncing (outbox pending)`.
 */
export async function refreshRelaySyncOutboxRuntime(
  userId: string,
  outbox: SyncOutboxStorage,
): Promise<number> {
  const pendingOutboxCount = await countPendingOutboxEntriesForStorage(
    userId,
    outbox,
  );
  const snap = readRelaySyncRuntimeSnapshot();
  if (pendingOutboxCount === 0) {
    patchRelaySyncRuntime({
      pendingOutboxCount: 0,
      ...(snap.phase === "syncing"
        ? { phase: "idle" as const, lastError: null }
        : {}),
    });
  } else if (snap.phase === "idle" || snap.phase === "syncing") {
    patchRelaySyncRuntime({
      pendingOutboxCount,
      phase: "syncing",
    });
  } else {
    patchRelaySyncRuntime({ pendingOutboxCount });
  }
  return pendingOutboxCount;
}

/** Earliest moment a non-published outbox row is eligible for another flush. */
export async function earliestOutboxRetryAt(
  userId: string,
  outbox: SyncOutboxStorage,
  now = Date.now(),
): Promise<number | null> {
  const rows = (await outbox.listAllEntriesForUser(userId)).filter(
    (row) => row.status !== "published",
  );
  if (rows.length === 0) return null;
  let earliest = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (row.status === "publishing") {
      earliest = Math.min(earliest, row.updatedAt + OUTBOX_PUBLISHING_LEASE_MS);
    } else {
      earliest = Math.min(earliest, row.nextAttemptAt);
    }
  }
  return Number.isFinite(earliest) ? Math.max(now, earliest) : now;
}
