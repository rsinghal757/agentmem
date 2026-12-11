import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import {
  parentMapForRevisions,
  revisionInAncestry,
} from "@/lib/vault/revision-ancestry";

type NoteAncestryCacheEntry = {
  parentByRevisionId: Map<string, string[]>;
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
    entry.parentByRevisionId.set(revision.revisionId, [...revision.parentRevisionIds]);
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
    entry = {
      parentByRevisionId: parentMapForRevisions(revisions),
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
  return revisionInAncestry(entry.parentByRevisionId, head, revisionId);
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