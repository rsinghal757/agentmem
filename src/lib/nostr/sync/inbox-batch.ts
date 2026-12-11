import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { createIngestBatchAncestryCache, ingestRemoteRevision } from "./inbox-ingest";
import { topologicalSortRevisions } from "./revision-topology";

function pathsTouchedByAppliedRevision(revision: NoteRevision): string[] {
  const paths = [normalizeVaultPath(revision.path)];
  const fromPath = revision.meta?.fromPath;
  if (typeof fromPath === "string" && fromPath.length > 0) {
    paths.push(normalizeVaultPath(fromPath));
  }
  return paths;
}

export type IngestRevisionBatchResult = {
  applied: number;
  stored: number;
  duplicate: number;
  passes: number;
  appliedPaths: string[];
};

/** Decrypt-sorted ingest with multi-pass application so orphans apply when parents land. */
export async function ingestRevisionBatch(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revisions: NoteRevision[],
): Promise<IngestRevisionBatchResult> {
  const sorted = topologicalSortRevisions(revisions);
  const counts: IngestRevisionBatchResult = {
    applied: 0,
    stored: 0,
    duplicate: 0,
    passes: 0,
    appliedPaths: [],
  };
  if (sorted.length === 0) return counts;

  const ancestryCache = createIngestBatchAncestryCache();
  const maxPasses = Math.min(sorted.length, 64);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    counts.passes += 1;
    let advancedHead = false;
    for (const revision of sorted) {
      const result = await ingestRemoteRevision(storage, userId, revision, {
        ancestryCache,
      });
      if (result === "applied") {
        counts.applied += 1;
        counts.appliedPaths.push(...pathsTouchedByAppliedRevision(revision));
        advancedHead = true;
      } else if (result === "stored") {
        counts.stored += 1;
      } else if (result === "duplicate") {
        counts.duplicate += 1;
      }
    }
    if (!advancedHead) break;
  }
  counts.appliedPaths = [...new Set(counts.appliedPaths)];
  return counts;
}