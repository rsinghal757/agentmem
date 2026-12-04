import type { VaultStorage } from "@/types/vault";
import { buildSearchDocument } from "./search-document";
import { loadVaultUpdatedAtMap, resolveVaultNoteUpdatedAt } from "./note-timestamps";
import { isVaultNoteContentMissing } from "./vault-note-content";
import { upsertSearchIndexFromRebuild } from "./search-index-upsert";
import type { VaultSearchIndex } from "./types";

export interface RebuildVaultSearchIndexOptions {
  embeddingsEnabled?: boolean;
}

/** Full index rebuild from vault storage (backfill or repair). */
export async function rebuildVaultSearchIndex(
  userId: string,
  storage: VaultStorage,
  index: VaultSearchIndex,
  options: RebuildVaultSearchIndexOptions = {},
): Promise<number> {
  const paths = await storage.list(userId, "", true);
  const mdPaths = paths.filter((path) => path.endsWith(".md"));
  const storagePathSet = new Set(mdPaths);
  const updatedAtByPath = await loadVaultUpdatedAtMap(storage, userId);

  const indexedPaths = await index.listForUser(userId);
  for (const doc of indexedPaths) {
    if (!storagePathSet.has(doc.path)) {
      await index.remove(userId, doc.path);
    }
  }

  let indexed = 0;

  for (const path of mdPaths) {
    const content = await storage.read(userId, path);
    if (isVaultNoteContentMissing(content)) {
      await index.remove(userId, path);
      continue;
    }

    const updatedAt = await resolveVaultNoteUpdatedAt(
      storage,
      userId,
      path,
      content,
      updatedAtByPath,
    );

    const searchDoc = buildSearchDocument(userId, path, content, {
      embeddingsEnabled: options.embeddingsEnabled,
      updatedAt,
    });
    if (!searchDoc) continue;

    const outcome = await upsertSearchIndexFromRebuild(index, storage, searchDoc, {
      content,
      updatedAt,
    });
    if (outcome === "written") {
      indexed += 1;
    }
  }

  await index.markSearchIndexBackfillComplete(userId);

  return indexed;
}