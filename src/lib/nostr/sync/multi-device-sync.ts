import type { Event } from "nostr-tools";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  ensureSyncOutboxAncestors,
  flushRelayOutboxNow,
  reconcileSyncVaultIdentity,
  getSyncOutboxStorage,
} from "./sync-coordinator";
import type { SyncOutboxStorage } from "./outbox-storage";
import { decryptRevisionEvent } from "./inbox-ingest";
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

export const RELAY_SYNC_CYCLE_LOCK = "agentmem-relay-sync-cycle";

export type RelaySyncCycleResult = {
  ingested: number;
  appliedPaths: string[];
  pendingOutboxCount: number;
  archivedBranchCount: number;
};

let activeCyclePublisher: RelayPublisher | null = null;
let activeCyclePublisherKey: string | null = null;

export function resetMultiDeviceSyncForTests(): void {
  activeCyclePublisher?.destroy();
  activeCyclePublisher = null;
  activeCyclePublisherKey = null;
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

function dedupeEventsById(events: Event[]): Event[] {
  const byId = new Map<string, Event>();
  for (const event of events) {
    if (!byId.has(event.id)) byId.set(event.id, event);
  }
  return [...byId.values()];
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
}): Promise<{ ingested: number; appliedPaths: string[]; eventsByRelay: Map<string, Event[]> }> {
  const empty = {
    ingested: 0,
    appliedPaths: [] as string[],
    eventsByRelay: new Map<string, Event[]>(),
  };
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return empty;

  const pubkey = await input.signer.getPublicKey();
  const eventsByRelay = new Map<string, Event[]>();

  for (const relayUrl of input.settings.relayUrls) {
    const cursor = await input.cursors.getCursor(input.userId, input.vaultId, relayUrl);
    const since =
      input.forceFullHistory === true
        ? undefined
        : sinceFromSyncCursor(cursor ?? null);
    const relayEvents = await input.publisher.queryEvents([relayUrl], {
      kinds: [OXMEM_KIND_REVISION],
      authors: [pubkey],
      since,
    });
    eventsByRelay.set(relayUrl, relayEvents);
  }

  const merged = dedupeEventsById(
    [...eventsByRelay.values()].flat(),
  );
  const revisions = [];
  for (const event of sortEventsForIngest(merged)) {
    const taggedVaultId = readRevisionVaultTag(event);
    if (!taggedVaultId || taggedVaultId !== input.vaultId) continue;
    try {
      revisions.push(
        await decryptRevisionEvent({
          signer: input.signer,
          authorPubkeyHex: pubkey,
          event,
          expectedVaultId: input.vaultId,
        }),
      );
    } catch {
      // Skip invalid ciphertext / schema events without aborting the batch.
    }
  }

  const counts = await ingestRevisionBatch(input.storage, input.userId, revisions);

  if (input.forceFullHistory === true) {
    await input.cursors.setReconcileMeta({
      userId: input.userId,
      vaultId: input.vaultId,
      lastFullReconciliationAt: Date.now(),
    });
  }

  for (const [relayUrl, relayEvents] of eventsByRelay) {
    const prior = await input.cursors.getCursor(input.userId, input.vaultId, relayUrl);
    const maxCreatedAt = relayEvents.reduce(
      (max, event) => Math.max(max, event.created_at),
      prior?.lastSeenCreatedAt ?? 0,
    );
    await input.cursors.upsertCursor({
      userId: input.userId,
      vaultId: input.vaultId,
      relayUrl,
      lastSeenCreatedAt: maxCreatedAt,
      hydrated: true,
    });
  }

  return {
    ingested: counts.applied + counts.stored,
    appliedPaths: counts.appliedPaths,
    eventsByRelay,
  };
}

export async function countPendingOutboxEntries(
  userId: string,
  outbox?: SyncOutboxStorage,
): Promise<number> {
  const rows = await (outbox ?? getSyncOutboxStorage()).listAllEntriesForUser(userId);
  return rows.filter((row) => row.status !== "published").length;
}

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
    };
  }
  if (!isRevisionCapableStorage(input.storage)) {
    return {
      ingested: 0,
      appliedPaths: [],
      pendingOutboxCount: 0,
      archivedBranchCount: 0,
    };
  }

  patchRelaySyncRuntime({ phase: "syncing", lastError: null });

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
    const now = Date.now();
    patchRelaySyncRuntime({
      phase: pendingOutboxCount > 0 ? "syncing" : "idle",
      lastSyncedAt: now,
      pendingOutboxCount,
      archivedBranchCount: divergence.archivedBranchCount,
      affectedNoteIds: divergence.affectedNoteIds,
    });

    return {
      ingested: pull.ingested,
      appliedPaths: pull.appliedPaths,
      pendingOutboxCount,
      archivedBranchCount: divergence.archivedBranchCount,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    patchRelaySyncRuntime({ phase: "error", lastError: message });
    throw error;
  }
}