import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { SyncOutboxStorage } from "./outbox-storage";
import { enqueueRevisionOutbox } from "./outbox-engine";
import { topologicalSortRevisions } from "./revision-topology";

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
    const published = await input.outbox.getPublishedEventId(input.userId, revision.revisionId);
    if (published) continue;
    const existing = await input.outbox.getEntry(input.userId, revision.revisionId);
    if (existing) {
      if (existing.status === "published") continue;
      if (existing.status === "pending" || existing.status === "publishing") continue;
    }
    await enqueueRevisionOutbox({
      outbox: input.outbox,
      userId: input.userId,
      vaultId: input.vaultId,
      revisionId: revision.revisionId,
      relayUrls: input.relayUrls,
    });
    enqueued += 1;
  }
  return enqueued;
}

/** Backfill every local note head when sync becomes eligible. */
export async function backfillRelayOutboxAncestors(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
  outbox: SyncOutboxStorage;
  vaultId: string;
  relayUrls: string[];
}): Promise<number> {
  const heads = await input.storage.listNoteHeads(input.userId);
  let total = 0;
  for (const head of heads) {
    total += await enqueueMissingAncestorsForNote({
      userId: input.userId,
      noteId: head.noteId,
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