export type RelaySyncRuntimePhase =
  | "idle"
  | "syncing"
  | "offline"
  | "error";

export type RelaySyncRuntimeSnapshotV1 = {
  phase: RelaySyncRuntimePhase;
  lastSyncedAt: number | null;
  lastError: string | null;
  pendingOutboxCount: number;
  archivedBranchCount: number;
  affectedNoteIds: string[];
  /** Inbound revisions that failed NIP-44 decrypt during the last complete relay pull. */
  decryptFailureCount: number;
  /**
   * Soft silent-cap ambiguity on the last pull: events may be applied, but
   * relay completeness was not verified (`unverified_ambiguous`). Watermarks
   * must not advance; UI should not claim a full sync.
   */
  completenessAmbiguous: boolean;
};

const OFFLINE_PHASE: RelaySyncRuntimeSnapshotV1 = {
  phase: "offline",
  lastSyncedAt: null,
  lastError: null,
  pendingOutboxCount: 0,
  archivedBranchCount: 0,
  affectedNoteIds: [],
  decryptFailureCount: 0,
  completenessAmbiguous: false,
};

let snapshot: RelaySyncRuntimeSnapshotV1 = { ...OFFLINE_PHASE, phase: "idle" };
const listeners = new Set<(next: RelaySyncRuntimeSnapshotV1) => void>();

export function readRelaySyncRuntimeSnapshot(): RelaySyncRuntimeSnapshotV1 {
  return { ...snapshot, affectedNoteIds: [...snapshot.affectedNoteIds] };
}

export function subscribeRelaySyncRuntime(
  listener: (next: RelaySyncRuntimeSnapshotV1) => void,
): () => void {
  listeners.add(listener);
  listener(readRelaySyncRuntimeSnapshot());
  return () => listeners.delete(listener);
}

export function resetRelaySyncRuntime(): void {
  snapshot = { ...OFFLINE_PHASE, phase: "idle" };
}

export function resetRelaySyncRuntimeForTests(): void {
  resetRelaySyncRuntime();
  listeners.clear();
}

function emit(): void {
  const next = readRelaySyncRuntimeSnapshot();
  for (const listener of listeners) {
    listener(next);
  }
}

export function patchRelaySyncRuntime(
  patch: Partial<RelaySyncRuntimeSnapshotV1>,
): RelaySyncRuntimeSnapshotV1 {
  snapshot = {
    ...snapshot,
    ...patch,
    affectedNoteIds: patch.affectedNoteIds
      ? [...patch.affectedNoteIds]
      : [...snapshot.affectedNoteIds],
  };
  emit();
  return readRelaySyncRuntimeSnapshot();
}

export function markRelaySyncOffline(): void {
  if (typeof globalThis.navigator !== "undefined" && globalThis.navigator.onLine === false) {
    patchRelaySyncRuntime({ phase: "offline" });
  }
}