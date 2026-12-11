import type { NoteHead, NoteRevision } from "@/types/vault";
import { revisionParentIds } from "./note-revision-engine";

export type SyncApplyResult = "applied" | "conflict";

/** Compare incoming revision parents to the live head inside a sync apply transaction. */
export function liveParentsMatchRevision(
  liveHead: NoteHead | null,
  revision: NoteRevision,
): boolean {
  const liveId = liveHead?.currentRevisionId ?? null;
  if (revision.operation === "merge" || revision.parentRevisionIds.length > 1) {
    if (!liveId) return revision.parentRevisionIds.length === 0;
    return revision.parentRevisionIds.includes(liveId);
  }
  const parents = revisionParentIds(liveHead);
  return (
    parents.length === revision.parentRevisionIds.length &&
    parents.every((id, index) => id === revision.parentRevisionIds[index])
  );
}