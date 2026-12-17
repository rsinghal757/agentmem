import type { Event } from "nostr-tools";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  ensureSyncOutboxAncestors,
  flushRelayOutboxNow,
  reconcileSyncVaultIdentity,
  getSyncOutboxStorage,
} from "./sync-coordinator";
import type { SyncOutboxStorage } from "./outbox-storage";
import { decryptRevisionEvent } from "./inbox-ingest";
import {
  clearRelayDecryptFailure,
  isRelayDecryptQuarantined,
  recordRelayDecryptFailure,
  relayDecryptFingerprint,
} from "./relay-decrypt-quarantine";
import { ingestRevisionBatch } from "./inbox-batch";
import { readRevisionVaultTag } from "@/lib/nostr/relay/event-validator";
import { createSimplePoolPublisher, type RelayPublisher } from "./relay-publisher";
import {
  getSyncCursorStorage,
  type SyncCursorStorage,
} from "./sync-cursor-storage";
import { isFullReconciliationDue, sinceFromSyncCursor } from "./sync-cursor-types";
import { summarizeSyncDivergence } from "./sync-divergence";
import {
  markRelaySyncOffline,
  patchRelaySyncRuntime,
} from "./sync-runtime-state";
import { countPendingOutboxEntriesForStorage } from "./outbox-runtime";
import {
  isUnverifiedAmbiguousPull,
  isVerifiedCompletePull,
  pullRevisionEventsFromRelay,
  type RelayPullCompleteness,
} from "./relay-revision-query";

export const RELAY_SYNC_CYCLE_LOCK = "agentmem-relay-sync-cycle";

export type RelaySyncCycleResult = {
  ingested: number;
  appliedPaths: string[];
  pendingOutboxCount: number;
  archivedBranchCount: number;
  /** False when any required relay pull/hydration step was incomplete or errored. */
  syncComplete: boolean;
};

export type RelayPullIncompleteReason = {
  relayUrl: string;
  error: string;
  completeness?: RelayPullCompleteness;
};

export type RelayPullWithCursorsResult = {
  ingested: number;
  appliedPaths: string[];
  eventsByRelay: Map<string, Event[]>;
  /**
   * True only when every configured relay pull finished with
   * `verified_complete`. Never true for `unverified_ambiguous` or
   * `incomplete_capped` (watermarks must not advance in those cases).
   */
  complete: boolean;
  incompleteRelays: RelayPullIncompleteReason[];
};

let activeCyclePublisher: RelayPublisher | null = null;
let activeCyclePublisherKey: string | null = null;

export function destroyMultiDevicePublishersForAccountTeardown(): void {
  activeCyclePublisher?.destroy();
  activeCyclePublisher = null;
  activeCyclePublisherKey = null;
}

export function resetMultiDeviceSyncForTests(): void {
  destroyMultiDevicePublishersForAccountTeardown();
}

async function resolveCyclePublisher(
  relayUrls: string[],
  signer: NostrSigner,
): Promise<RelayPublisher> {
  const pubkey = await signer.getPublicKey();
  const key = JSON.stringify({ pubkey, relays: [...relayUrls].sort() });
  if (activeCyclePublisher && activeCyclePublisherKey === key) {
    return activeCyclePublisher;
  }
  activeCyclePublisher?.destroy();
  activeCyclePublisher = createSimplePoolPublisher({ relayUrls, signer });
  activeCyclePublisherKey = key;
  return activeCyclePublisher;
}

function sortEventsForIngest(events: Event[]): Event[] {
  return [...events].sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.id.localeCompare(b.id);
  });
}

type RelayPullDiagnostics = {
  relayUrl: string;
  events: Event[];
  pullComplete: boolean;
  pullError: string | null;
  pullCompleteness?: RelayPullCompleteness;
  /** Soft silent-cap ambiguity: keep reconciliation eligible, no fatal sync error. */
  softAmbiguous?: boolean;
  decryptFailures: number;
  oldestDecryptFailureCreatedAt: number | null;
};

async function pullAndIngestRelayEvents(input: {
  relayUrl: string;
  events: Event[];
  pullComplete: boolean;
  signer: NostrSigner;
  pubkey: string;
  vaultId: string;
}): Promise<{
  revisions: Awaited<ReturnType<typeof decryptRevisionEvent>>[];
  decryptFailures: number;
  quarantinedDecryptFailures: number;
  oldestDecryptFailureCreatedAt: number | null;
}> {
  const revisions = [];
  let decryptFailures = 0;
  let quarantinedDecryptFailures = 0;
  let oldestDecryptFailureCreatedAt: number | null = null;
  const fingerprint = relayDecryptFingerprint(input.pubkey, input.vaultId);

  for (const event of sortEventsForIngest(input.events)) {
    const taggedVaultId = readRevisionVaultTag(event);
    if (!taggedVaultId || taggedVaultId !== input.vaultId) continue;
    if (isRelayDecryptQuarantined(event.id, fingerprint)) {
      quarantinedDecryptFailures += 1;
      continue;
    }
    try {
      const revision = await decryptRevisionEvent({
        signer: input.signer,
        authorPubkeyHex: input.pubkey,
        event,
        expectedVaultId: input.vaultId,
      });
      clearRelayDecryptFailure(event.id);
      revisions.push(revision);
    } catch {
      if (input.pullComplete) {
        decryptFailures += 1;
        const quarantined = recordRelayDecryptFailure(event.id, fingerprint);
        if (quarantined) {
          quarantinedDecryptFailures += 1;
        } else {
          oldestDecryptFailureCreatedAt =
            oldestDecryptFailureCreatedAt == null
              ? event.created_at
              : Math.min(oldestDecryptFailureCreatedAt, event.created_at);
        }
      }
    }
  }

  return {
    revisions,
    decryptFailures,
    quarantinedDecryptFailures,
    oldestDecryptFailureCreatedAt,
  };
}

export async function pullRevisionsFromRelaysWithCursors(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  vaultId: string;
  publisher: RelayPublisher;
  cursors: SyncCursorStorage;
  /** Skip cursor `since` and pull full history from every relay (cold-start hydration). */
  forceFullHistory?: boolean;
  /** Relay REQ page size (tests may lower to simulate capped relays). */
  relayQueryPageSize?: number;
  /** Per-page EOSE timeout (tests may lower to exercise missing-EOSE). */
  relayPageTimeoutMs?: number;
}): Promise<RelayPullWithCursorsResult> {
  const empty: RelayPullWithCursorsResult = {
    ingested: 0,
    appliedPaths: [],
    eventsByRelay: new Map<string, Event[]>(),
    complete: true,
    incompleteRelays: [],
  };
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return empty;

  const pubkey = await input.signer.getPublicKey();
  const eventsByRelay = new Map<string, Event[]>();
  const diagnostics: RelayPullDiagnostics[] = [];

  for (const relayUrl of input.settings.relayUrls) {
    const cursor = await input.cursors.getCursor(input.userId, input.vaultId, relayUrl);
    const since =
      input.forceFullHistory === true
        ? undefined
        : sinceFromSyncCursor(cursor ?? null);
    const outcome = await pullRevisionEventsFromRelay(
      input.publisher,
      relayUrl,
      { authors: [pubkey], vaultId: input.vaultId, since },
      {
        pageSize: input.relayQueryPageSize,
        pageTimeoutMs: input.relayPageTimeoutMs,
      },
    );
    eventsByRelay.set(relayUrl, outcome.events);
    const verified = isVerifiedCompletePull(outcome);
    const pullError =
      outcome.status === "complete"
        ? null
        : outcome.status === "incomplete" ||
            outcome.status === "error" ||
            outcome.status === "timeout"
          ? outcome.error
          : "relay_pull_incomplete";
    diagnostics.push({
      relayUrl,
      events: outcome.events,
      pullComplete: verified,
      pullError,
      pullCompleteness: verified
        ? "verified_complete"
        : outcome.status === "incomplete"
          ? outcome.completeness
          : undefined,
      softAmbiguous: isUnverifiedAmbiguousPull(outcome),
      decryptFailures: 0,
      oldestDecryptFailureCreatedAt: null,
    });
  }

  let totalDecryptFailures = 0;

  const allRevisions = [];
  for (const diag of diagnostics) {
    const ingested = await pullAndIngestRelayEvents({
      relayUrl: diag.relayUrl,
      events: diag.events,
      pullComplete: diag.pullComplete,
      signer: input.signer,
      pubkey,
      vaultId: input.vaultId,
    });
    diag.decryptFailures = ingested.decryptFailures + ingested.quarantinedDecryptFailures;
    diag.oldestDecryptFailureCreatedAt = ingested.oldestDecryptFailureCreatedAt;
    totalDecryptFailures += ingested.decryptFailures + ingested.quarantinedDecryptFailures;
    allRevisions.push(...ingested.revisions);
  }

  const counts = await ingestRevisionBatch(input.storage, input.userId, allRevisions);

  const incompleteRelays = diagnostics
    .filter((diag) => !diag.pullComplete || diag.pullError != null)
    .map((diag) => ({
      relayUrl: diag.relayUrl,
      error: diag.pullError ?? "relay_pull_incomplete",
      ...(diag.pullCompleteness ? { completeness: diag.pullCompleteness } : {}),
    }));
  const allPullsComplete = incompleteRelays.length === 0;

  // Never advance the full-reconciliation checkpoint unless every relay verified
  // complete. Soft ambiguous / capped pulls stay reconciliation-eligible.
  if (input.forceFullHistory === true && allPullsComplete) {
    await input.cursors.setReconcileMeta({
      userId: input.userId,
      vaultId: input.vaultId,
      lastFullReconciliationAt: Date.now(),
    });
  }

  for (const diag of diagnostics) {
    const prior = await input.cursors.getCursor(input.userId, input.vaultId, diag.relayUrl);
    // CRITICAL: never advance complete-sync watermarks for incomplete_capped or
    // unverified_ambiguous — missing events may still exist on the relay.
    if (!diag.pullComplete || diag.pullError != null) {
      continue;
    }

    const relayEvents = diag.events;
    const maxCreatedAt = relayEvents.reduce(
      (max, event) => Math.max(max, event.created_at),
      prior?.lastSeenCreatedAt ?? 0,
    );
    let lastSeenCreatedAt = maxCreatedAt;
    if (diag.oldestDecryptFailureCreatedAt != null) {
      lastSeenCreatedAt = Math.min(
        lastSeenCreatedAt,
        Math.max(0, diag.oldestDecryptFailureCreatedAt - 1),
      );
    }

    await input.cursors.upsertCursor({
      userId: input.userId,
      vaultId: input.vaultId,
      relayUrl: diag.relayUrl,
      lastSeenCreatedAt,
      hydrated: true,
    });
  }

  patchRelaySyncRuntime({
    decryptFailureCount: totalDecryptFailures === 0 ? 0 : totalDecryptFailures,
  });

  return {
    ingested: counts.applied + counts.stored,
    appliedPaths: counts.appliedPaths,
    eventsByRelay,
    complete: allPullsComplete,
    incompleteRelays,
  };
}

export async function countPendingOutboxEntries(
  userId: string,
  outbox?: SyncOutboxStorage,
): Promise<number> {
  return countPendingOutboxEntriesForStorage(
    userId,
    outbox ?? getSyncOutboxStorage(),
  );
}

export { refreshRelaySyncOutboxRuntime } from "./outbox-runtime";

export async function withRelaySyncCycleLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(RELAY_SYNC_CYCLE_LOCK, () => fn());
  }
  return fn();
}

/** Flush outbox, incremental relay pull with durable cursors, divergence summary. */
export async function runRelaySyncCycle(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  cursors?: SyncCursorStorage;
  outbox?: SyncOutboxStorage;
  forceFullHistory?: boolean;
  /** Per-page EOSE timeout override (tests). */
  relayPageTimeoutMs?: number;
  relayQueryPageSize?: number;
}): Promise<RelaySyncCycleResult> {
  if (typeof globalThis.navigator !== "undefined" && globalThis.navigator.onLine === false) {
    markRelaySyncOffline();
    const pendingOutboxCount = await countPendingOutboxEntries(input.userId, input.outbox);
    patchRelaySyncRuntime({ phase: "offline", pendingOutboxCount });
    return {
      ingested: 0,
      appliedPaths: [],
      pendingOutboxCount,
      archivedBranchCount: 0,
      syncComplete: false,
    };
  }

  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) {
    patchRelaySyncRuntime({
      phase: "idle",
      pendingOutboxCount: 0,
      archivedBranchCount: 0,
      affectedNoteIds: [],
    });
    return {
      ingested: 0,
      appliedPaths: [],
      pendingOutboxCount: 0,
      archivedBranchCount: 0,
      syncComplete: true,
    };
  }
  if (!isRevisionCapableStorage(input.storage)) {
    return {
      ingested: 0,
      appliedPaths: [],
      pendingOutboxCount: 0,
      archivedBranchCount: 0,
      syncComplete: false,
    };
  }

  patchRelaySyncRuntime({
    phase: "syncing",
    lastError: null,
    completenessAmbiguous: false,
  });

  try {
    const outbox = input.outbox ?? getSyncOutboxStorage();
    const vaultId = await reconcileSyncVaultIdentity({
      userId: input.userId,
      outbox,
      signer: input.signer,
    });
    if (!vaultId) {
      patchRelaySyncRuntime({ phase: "idle" });
      return {
        ingested: 0,
        appliedPaths: [],
        pendingOutboxCount: 0,
        archivedBranchCount: 0,
        syncComplete: false,
      };
    }

    const cursors = input.cursors ?? getSyncCursorStorage();

    await ensureSyncOutboxAncestors({
      userId: input.userId,
      storage: input.storage,
      settings: input.settings,
      outbox,
      signer: input.signer,
    });
    await flushRelayOutboxNow({
      userId: input.userId,
      signer: input.signer,
      settings: input.settings,
      storage: input.storage,
      outbox,
    });

    const publisher = await resolveCyclePublisher(input.settings.relayUrls, input.signer);
    const reconcileMeta = await cursors.getReconcileMeta(input.userId, vaultId);
    let needsFullHistory = input.forceFullHistory === true;
    if (!needsFullHistory) {
      for (const relayUrl of input.settings.relayUrls) {
        const cursor = await cursors.getCursor(input.userId, vaultId, relayUrl);
        if (!cursor?.hydrated) {
          needsFullHistory = true;
          break;
        }
      }
    }
    if (!needsFullHistory && isFullReconciliationDue(reconcileMeta)) {
      needsFullHistory = true;
    }

    const pull = await pullRevisionsFromRelaysWithCursors({
      userId: input.userId,
      signer: input.signer,
      settings: input.settings,
      storage: input.storage,
      vaultId,
      publisher,
      cursors,
      forceFullHistory: needsFullHistory,
      relayQueryPageSize: input.relayQueryPageSize,
      relayPageTimeoutMs: input.relayPageTimeoutMs,
    });

    await flushRelayOutboxNow({
      userId: input.userId,
      signer: input.signer,
      settings: input.settings,
      storage: input.storage,
      outbox,
    });

    const pendingOutboxCount = await countPendingOutboxEntries(input.userId, outbox);
    const divergence = await summarizeSyncDivergence(input.storage, input.userId);
    const syncComplete = pull.complete;
    const onlySoftAmbiguous =
      !syncComplete &&
      pull.incompleteRelays.length > 0 &&
      pull.incompleteRelays.every(
        (row) => row.completeness === "unverified_ambiguous",
      );

    if (!syncComplete && onlySoftAmbiguous) {
      // Soft silent-cap ambiguity: events were applied, watermarks were NOT
      // advanced, reconciliation stays eligible. Do NOT treat as a fatal sync
      // error — ordinary uncapped same-second convergence must keep working.
      // Surface ambiguity in sync status so UI does not claim a full sync.
      patchRelaySyncRuntime({
        phase: pendingOutboxCount > 0 ? "syncing" : "idle",
        lastError: null,
        completenessAmbiguous: true,
        pendingOutboxCount,
        archivedBranchCount: divergence.archivedBranchCount,
        affectedNoteIds: divergence.affectedNoteIds,
      });
    } else if (!syncComplete) {
      const detail =
        pull.incompleteRelays
          .map((row) => `${row.relayUrl}: ${row.error}`)
          .join("; ") || "relay_pull_incomplete";
      patchRelaySyncRuntime({
        phase: "error",
        lastError: `Incomplete relay sync: ${detail}`,
        completenessAmbiguous: false,
        pendingOutboxCount,
        archivedBranchCount: divergence.archivedBranchCount,
        affectedNoteIds: divergence.affectedNoteIds,
      });
    } else {
      patchRelaySyncRuntime({
        phase: pendingOutboxCount > 0 ? "syncing" : "idle",
        lastSyncedAt: Date.now(),
        lastError: null,
        completenessAmbiguous: false,
        pendingOutboxCount,
        archivedBranchCount: divergence.archivedBranchCount,
        affectedNoteIds: divergence.affectedNoteIds,
      });
    }

    return {
      ingested: pull.ingested,
      appliedPaths: pull.appliedPaths,
      pendingOutboxCount,
      archivedBranchCount: divergence.archivedBranchCount,
      syncComplete,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    patchRelaySyncRuntime({ phase: "error", lastError: message });
    throw error;
  }
}