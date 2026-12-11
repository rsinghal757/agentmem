import type { NoteRevision } from "@/types/vault";

/** Build parent lookup for all revisions (supports multi-parent merge nodes). */
export function parentMapForRevisions(
  revisions: NoteRevision[],
): Map<string, string[]> {
  const byId = new Set(revisions.map((r) => r.revisionId));
  const parentByRevisionId = new Map<string, string[]>();
  for (const revision of revisions) {
    parentByRevisionId.set(
      revision.revisionId,
      revision.parentRevisionIds.filter((id) => byId.has(id)),
    );
  }
  return parentByRevisionId;
}

/** True when {@link revisionId} is the head or appears in its ancestor closure (multi-parent BFS). */
export function revisionInAncestry(
  parentByRevisionId: Map<string, string[]>,
  headRevisionId: string | null | undefined,
  revisionId: string,
): boolean {
  if (!headRevisionId) return false;
  if (headRevisionId === revisionId) return true;
  const seen = new Set<string>();
  const stack = [headRevisionId];
  while (stack.length > 0) {
    const cursor = stack.pop()!;
    if (seen.has(cursor)) continue;
    seen.add(cursor);
    if (cursor === revisionId) return true;
    for (const parent of parentByRevisionId.get(cursor) ?? []) {
      if (!seen.has(parent)) stack.push(parent);
    }
  }
  return false;
}

/** Revisions not on the applied head ancestry (unresolved branch material). */
export function revisionsOffHeadAncestry(
  revisions: NoteRevision[],
  headRevisionId: string | null | undefined,
): NoteRevision[] {
  const parentByRevisionId = parentMapForRevisions(revisions);
  return revisions.filter(
    (revision) =>
      !revisionInAncestry(parentByRevisionId, headRevisionId, revision.revisionId),
  );
}

/** Tips among off-ancestry revisions (not listed as a parent by another off-ancestry revision). */
export function activeBranchTips(
  revisions: NoteRevision[],
  headRevisionId: string | null | undefined,
): NoteRevision[] {
  const off = revisionsOffHeadAncestry(revisions, headRevisionId);
  if (off.length === 0) return [];
  const offIds = new Set(off.map((r) => r.revisionId));
  const parentByRevisionId = parentMapForRevisions(revisions);
  const referencedByOffChild = new Set<string>();
  for (const revision of off) {
    for (const parentId of parentByRevisionId.get(revision.revisionId) ?? []) {
      if (offIds.has(parentId)) referencedByOffChild.add(parentId);
    }
  }
  return off
    .filter((revision) => !referencedByOffChild.has(revision.revisionId))
    .sort((a, b) => a.revisionId.localeCompare(b.revisionId));
}