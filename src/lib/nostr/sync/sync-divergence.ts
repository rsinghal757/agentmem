import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";

export type SyncDivergenceSummaryV1 = {
  /** Revisions stored locally that are not on the applied head ancestry (archived branches). */
  archivedBranchCount: number;
  affectedNoteIds: string[];
};

function revisionInAncestry(
  parentByRevisionId: Map<string, string | undefined>,
  headRevisionId: string | null | undefined,
  revisionId: string,
): boolean {
  if (!headRevisionId) return false;
  if (headRevisionId === revisionId) return true;
  let cursor: string | undefined = headRevisionId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor === revisionId) return true;
    cursor = parentByRevisionId.get(cursor);
  }
  return false;
}

/** Summarize divergent/archived revision branches for PR 11 UI hooks. */
export async function summarizeSyncDivergence(
  storage: RevisionCapableVaultStorage,
  userId: string,
): Promise<SyncDivergenceSummaryV1> {
  const revisions = await storage.listAllRevisionsForUser(userId);
  const byNote = new Map<string, NoteRevision[]>();
  for (const revision of revisions) {
    const list = byNote.get(revision.noteId) ?? [];
    list.push(revision);
    byNote.set(revision.noteId, list);
  }

  const affected = new Set<string>();
  let archivedBranchCount = 0;

  for (const [noteId, noteRevisions] of byNote) {
    const head = await storage.getNoteHeadById(userId, noteId);
    const headRevisionId = head?.currentRevisionId ?? null;
    const parentByRevisionId = new Map(
      noteRevisions.map((row) => [row.revisionId, row.parentRevisionIds[0]] as const),
    );
    for (const revision of noteRevisions) {
      if (revisionInAncestry(parentByRevisionId, headRevisionId, revision.revisionId)) {
        continue;
      }
      archivedBranchCount += 1;
      affected.add(noteId);
    }
  }

  return {
    archivedBranchCount,
    affectedNoteIds: [...affected].sort(),
  };
}