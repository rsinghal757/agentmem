import type { NoteRevision } from "@/types/vault";

/** Parent-before-child ordering for a revision DAG fragment. */
export function topologicalSortRevisions(revisions: NoteRevision[]): NoteRevision[] {
  const byId = new Map(revisions.map((revision) => [revision.revisionId, revision]));
  const visited = new Set<string>();
  const sorted: NoteRevision[] = [];

  const visit = (revisionId: string) => {
    if (visited.has(revisionId)) return;
    const revision = byId.get(revisionId);
    if (!revision) return;
    for (const parentId of revision.parentRevisionIds) {
      visit(parentId);
    }
    visited.add(revisionId);
    sorted.push(revision);
  };

  for (const revision of revisions) {
    visit(revision.revisionId);
  }
  return sorted;
}