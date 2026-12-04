import type { VaultStorage } from "@/types/vault";
import { buildSearchDocument } from "./search-document";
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
  await index.removeAllForUser(userId);
  const paths = await storage.list(userId, "", true);
  const mdPaths = paths.filter((path) => path.endsWith(".md"));
  let indexed = 0;

  for (const path of mdPaths) {
    const content = await storage.read(userId, path);
    if (!content) continue;
    const doc = buildSearchDocument(userId, path, content, {
      embeddingsEnabled: options.embeddingsEnabled,
    });
    if (!doc) continue;
    await index.upsert(doc);
    indexed += 1;
  }

  await index.markSearchIndexBackfillComplete(userId);

  return indexed;
}