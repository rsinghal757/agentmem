import type { VaultStorage } from "@/types/vault";
import { readVaultNoteForAggregate } from "@/lib/vault/safe-vault-read";
import { buildSearchDocument } from "./search-document";
import { loadVaultUpdatedAtMap, resolveVaultNoteUpdatedAt } from "./note-timestamps";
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
    const read = await readVaultNoteForAggregate(storage, userId, path);
    if (read.kind === "missing" || read.kind === "encrypted_locked") {
      await index.remove(userId, path);
      continue;
    }
    const content = read.content;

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