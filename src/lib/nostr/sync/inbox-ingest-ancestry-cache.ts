import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";

type NoteAncestryCacheEntry = {
  parentByRevisionId: Map<string, string | undefined>;
  trackedHeadRevisionId: string | null;
};

export type IngestBatchAncestryCache = {
  byNote: Map<string, NoteAncestryCacheEntry>;
};

export function createIngestBatchAncestryCache(): IngestBatchAncestryCache {
  return { byNote: new Map() };
}

export function registerRevisionInAncestryCache(
  entry: NoteAncestryCacheEntry,
  revision: NoteRevision,
): void {
  if (!entry.parentByRevisionId.has(revision.revisionId)) {
    entry.parentByRevisionId.set(revision.revisionId, revision.parentRevisionIds[0]);
  }
}

export async function ensureNoteAncestryLoaded(
  cache: IngestBatchAncestryCache,
  storage: RevisionCapableVaultStorage,
  userId: string,
  noteId: string,
  currentHeadRevisionId: string | null | undefined,
): Promise<NoteAncestryCacheEntry> {
  let entry = cache.byNote.get(noteId);
  if (!entry) {
    const revisions = await storage.listRevisions(userId, noteId);
    const parentByRevisionId = new Map(
      revisions.map((row) => [row.revisionId, row.parentRevisionIds[0]] as const),
    );
    entry = {
      parentByRevisionId,
      trackedHeadRevisionId: currentHeadRevisionId ?? null,
    };
    cache.byNote.set(noteId, entry);
    return entry;
  }
  if (entry.trackedHeadRevisionId === null && currentHeadRevisionId) {
    entry.trackedHeadRevisionId = currentHeadRevisionId;
  }
  return entry;
}

export function revisionInCachedAncestry(
  entry: NoteAncestryCacheEntry,
  revisionId: string,
  fallbackHeadRevisionId: string | null | undefined,
): boolean {
  const head = entry.trackedHeadRevisionId ?? fallbackHeadRevisionId ?? null;
  if (!head) return false;
  if (head === revisionId) return true;
  let cursor: string | undefined = head;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor === revisionId) return true;
    cursor = entry.parentByRevisionId.get(cursor);
  }
  return false;
}

export function advanceAncestryHead(
  entry: NoteAncestryCacheEntry,
  revision: NoteRevision,
): void {
  registerRevisionInAncestryCache(entry, revision);
  entry.trackedHeadRevisionId = revision.revisionId;
}

export async function isRevisionInAppliedAncestryWithCache(
  cache: IngestBatchAncestryCache,
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
  currentHead: NoteHead | null,
): Promise<boolean> {
  const entry = await ensureNoteAncestryLoaded(
    cache,
    storage,
    userId,
    revision.noteId,
    currentHead?.currentRevisionId,
  );
  registerRevisionInAncestryCache(entry, revision);
  return revisionInCachedAncestry(
    entry,
    revision.revisionId,
    currentHead?.currentRevisionId,
  );
}

export async function recordAppliedRevisionInAncestryCache(
  cache: IngestBatchAncestryCache,
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
  currentHead: NoteHead | null,
): Promise<void> {
  const entry = await ensureNoteAncestryLoaded(
    cache,
    storage,
    userId,
    revision.noteId,
    currentHead?.currentRevisionId,
  );
  advanceAncestryHead(entry, revision);
}