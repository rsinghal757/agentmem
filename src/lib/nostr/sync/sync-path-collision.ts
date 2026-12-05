import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { normalizeVaultPath } from "@/lib/vault/paths";

export function pathOccupiedByOtherLiveNote(head: NoteHead | null, noteId: string): boolean {
  return !!(head && !head.deleted && head.noteId !== noteId);
}

/** True when the revision destination path is held by a different live note. */
export async function destinationPathOccupiedByOtherNote(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
): Promise<boolean> {
  const head = await storage.getNoteHead(userId, normalizeVaultPath(revision.path));
  return pathOccupiedByOtherLiveNote(head, revision.noteId);
}