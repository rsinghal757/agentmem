import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { ingestRemoteRevision } from "./inbox-ingest";
import { topologicalSortRevisions } from "./revision-topology";

/** Decrypt-sorted ingest with multi-pass application so orphans apply when parents land. */
export async function ingestRevisionBatch(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revisions: NoteRevision[],
): Promise<{ applied: number; stored: number; duplicate: number }> {
  const sorted = topologicalSortRevisions(revisions);
  const counts = { applied: 0, stored: 0, duplicate: 0 };
  if (sorted.length === 0) return counts;

  const maxPasses = Math.max(2, sorted.length + 1);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let progress = false;
    for (const revision of sorted) {
      const result = await ingestRemoteRevision(storage, userId, revision);
      if (result === "applied") {
        counts.applied += 1;
        progress = true;
      } else if (result === "stored") {
        counts.stored += 1;
        progress = true;
      } else if (result === "duplicate") {
        counts.duplicate += 1;
      }
    }
    if (!progress) break;
  }
  return counts;
}