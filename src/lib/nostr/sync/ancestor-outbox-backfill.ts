import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { SyncOutboxStorage } from "./outbox-storage";
import { enqueueRevisionOutbox } from "./outbox-engine";
import { topologicalSortRevisions } from "./revision-topology";
import { relaysMissingPublication } from "./outbox-types";

/** Enqueue unpublished revisions for one note in parent-first order (idempotent). */
export async function enqueueMissingAncestorsForNote(input: {
  userId: string;
  noteId: string;
  storage: RevisionCapableVaultStorage;
  outbox: SyncOutboxStorage;
  vaultId: string;
  relayUrls: string[];
}): Promise<number> {
  const revisions = await input.storage.listRevisions(input.userId, input.noteId);
  const ordered = topologicalSortRevisions(revisions);
  let enqueued = 0;
  for (const revision of ordered) {
    const existing = await input.outbox.getEntry(input.userId, revision.revisionId);
    const missingRelays = relaysMissingPublication(input.relayUrls, existing?.relayAcks);
    if (missingRelays.length === 0) continue;
    if (
      existing &&
      (existing.status === "pending" || existing.status === "publishing") &&
      missingRelays.every((url) => existing.relayAcks[url] === "pending")
    ) {
      continue;
    }
    await enqueueRevisionOutbox({
      outbox: input.outbox,
      userId: input.userId,
      vaultId: input.vaultId,
      revisionId: revision.revisionId,
      relayUrls: missingRelays,
    });
    enqueued += 1;
  }
  return enqueued;
}

/** Note ids with a live head and/or revision-only history (deleted tombstones). */
export async function discoverNoteIdsForRelayBackfill(
  storage: RevisionCapableVaultStorage,
  userId: string,
): Promise<string[]> {
  const ids = new Set<string>();
  for (const head of await storage.listNoteHeads(userId)) {
    ids.add(head.noteId);
  }
  for (const revision of await storage.listAllRevisionsForUser(userId)) {
    ids.add(revision.noteId);
  }
  return [...ids];
}

/** Backfill every local note head when sync becomes eligible. */
export async function backfillRelayOutboxAncestors(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
  outbox: SyncOutboxStorage;
  vaultId: string;
  relayUrls: string[];
}): Promise<number> {
  const noteIds = await discoverNoteIdsForRelayBackfill(input.storage, input.userId);
  let total = 0;
  for (const noteId of noteIds) {
    total += await enqueueMissingAncestorsForNote({
      userId: input.userId,
      noteId,
      storage: input.storage,
      outbox: input.outbox,
      vaultId: input.vaultId,
      relayUrls: input.relayUrls,
    });
  }
  return total;
}

export function collectAncestorChain(
  revisions: NoteRevision[],
  headRevisionId: string,
): NoteRevision[] {
  const byId = new Map(revisions.map((revision) => [revision.revisionId, revision]));
  const chain: NoteRevision[] = [];
  let cursor: string | undefined = headRevisionId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const revision = byId.get(cursor);
    if (!revision) break;
    chain.push(revision);
    cursor = revision.parentRevisionIds[0];
  }
  return chain.reverse();
}