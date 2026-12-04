import type { VaultStorage } from "@/types/vault";
import type { VaultSearchDocument, VaultSearchIndex } from "./types";

export type SearchIndexUpsertOutcome = "written" | "skipped" | "removed";

export interface RebuildSearchIndexSnapshot {
  content: string;
  updatedAt: number;
}

/** Incremental index write: only replaces an existing row when incoming is newer or equal. */
export async function upsertSearchIndexDocument(
  index: VaultSearchIndex,
  doc: VaultSearchDocument,
): Promise<SearchIndexUpsertOutcome> {
  const outcome = await index.compareAndSetIncremental(doc);
  return outcome === "written" ? "written" : "skipped";
}

/**
 * Rebuild-safe upsert: never clobber a newer incremental row or resurrect deleted notes.
 */
export async function upsertSearchIndexFromRebuild(
  index: VaultSearchIndex,
  storage: VaultStorage,
  doc: VaultSearchDocument,
  snapshot: RebuildSearchIndexSnapshot,
): Promise<SearchIndexUpsertOutcome> {
  if (!(await storage.exists(doc.userId, doc.path))) {
    await index.remove(doc.userId, doc.path);
    return "removed";
  }

  const currentContent = await storage.read(doc.userId, doc.path);
  if (currentContent === null || currentContent !== snapshot.content) {
    return "skipped";
  }

  const contentHash = doc.contentHash;
  const indexed = await index.getDocument(doc.userId, doc.path);
  const outcome = await index.compareAndSetFromRebuild(
    { ...doc, indexVersion: 0, contentHash },
    {
      content: snapshot.content,
      contentHash,
      updatedAt: snapshot.updatedAt,
      indexVersion: indexed?.indexVersion ?? 0,
    },
  );
  return outcome === "written" ? "written" : "skipped";
}