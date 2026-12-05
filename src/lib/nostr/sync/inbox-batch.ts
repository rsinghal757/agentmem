import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { ingestRemoteRevision } from "./inbox-ingest";
import { topologicalSortRevisions } from "./revision-topology";

/** Decrypt-sorted ingest with multi-pass application so orphans apply when parents land. */
export async function ingestRevisionBatch(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revisions: NoteRevision[],
): Promise<{ applied: number; stored: number; duplicate: number; passes: number }> {
  const sorted = topologicalSortRevisions(revisions);
  const counts = { applied: 0, stored: 0, duplicate: 0, passes: 0 };
  if (sorted.length === 0) return counts;

  const maxPasses = Math.min(sorted.length, 64);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    counts.passes += 1;
    let advancedHead = false;
    for (const revision of sorted) {
      const result = await ingestRemoteRevision(storage, userId, revision);
      if (result === "applied") {
        counts.applied += 1;
        advancedHead = true;
      } else if (result === "stored") {
        counts.stored += 1;
      } else if (result === "duplicate") {
        counts.duplicate += 1;
      }
    }
    if (!advancedHead) break;
  }
  return counts;
}