import type { VaultStorage } from "@/types/vault";
import { rebuildVaultSearchIndex } from "./rebuild";
import type { VaultSearchIndex } from "./types";

type HostedSearchRefreshable = VaultStorage & {
  refreshSearchDerivedFields(
    userId: string,
    options?: { embeddingsEnabled?: boolean },
  ): Promise<number>;
};

function canRefreshHostedSearch(storage: VaultStorage): storage is HostedSearchRefreshable {
  return (
    typeof (storage as HostedSearchRefreshable).refreshSearchDerivedFields === "function"
  );
}

export interface EnsureSearchIndexReadyOptions {
  wantsEmbeddings?: boolean;
}

/** Run full backfill until the index reports completion, then optionally refresh embeddings. */
export async function ensureVaultSearchIndexReady(
  userId: string,
  storage: VaultStorage,
  index: VaultSearchIndex,
  options: EnsureSearchIndexReadyOptions = {},
): Promise<void> {
  const wantsEmbeddings = Boolean(options.wantsEmbeddings);
  let complete = await index.isSearchIndexBackfillComplete(userId);

  if (!complete) {
    await rebuildVaultSearchIndex(userId, storage, index, {
      embeddingsEnabled: wantsEmbeddings,
    });
    if (canRefreshHostedSearch(storage)) {
      await storage.refreshSearchDerivedFields(userId, {
        embeddingsEnabled: wantsEmbeddings,
      });
    }
    complete = true;
  }

  if (complete && wantsEmbeddings) {
    const docs = await index.listForUser(userId);
    if (docs.some((doc) => !doc.embedding)) {
      await rebuildVaultSearchIndex(userId, storage, index, { embeddingsEnabled: true });
      if (canRefreshHostedSearch(storage)) {
        await storage.refreshSearchDerivedFields(userId, { embeddingsEnabled: true });
      }
    }
  }
}