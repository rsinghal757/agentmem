import type { VaultStorage } from "@/types/vault";
import { rebuildVaultSearchIndex } from "./rebuild";
import type { VaultSearchIndex } from "./types";

type HostedSearchRefreshable = VaultStorage & {
  refreshSearchDerivedFields(
    userId: string,
    options?: { embeddingsEnabled?: boolean },
  ): Promise<number>;
};

export function canRefreshHostedSearch(storage: VaultStorage): storage is HostedSearchRefreshable {
  return (
    typeof (storage as HostedSearchRefreshable).refreshSearchDerivedFields === "function"
  );
}

export interface EnsureSearchIndexReadyOptions {
  wantsEmbeddings?: boolean;
}

async function refreshHostedSearchIndex(
  userId: string,
  storage: HostedSearchRefreshable,
  wantsEmbeddings: boolean,
): Promise<void> {
  await storage.refreshSearchDerivedFields(userId, {
    embeddingsEnabled: wantsEmbeddings,
  });
}

/** Run full backfill until the index reports completion, then optionally refresh embeddings. */
export async function ensureVaultSearchIndexReady(
  userId: string,
  storage: VaultStorage,
  index: VaultSearchIndex,
  options: EnsureSearchIndexReadyOptions = {},
): Promise<void> {
  const wantsEmbeddings = Boolean(options.wantsEmbeddings);
  const hosted = canRefreshHostedSearch(storage);
  let complete = await index.isSearchIndexBackfillComplete(userId);

  if (!complete) {
    if (hosted) {
      await refreshHostedSearchIndex(userId, storage, wantsEmbeddings);
    } else {
      await rebuildVaultSearchIndex(userId, storage, index, {
        embeddingsEnabled: wantsEmbeddings,
      });
    }
    complete = true;
  }

  if (complete && wantsEmbeddings) {
    if (hosted) {
      const docs = await index.listForUser(userId);
      if (docs.some((doc) => !doc.embedding)) {
        await refreshHostedSearchIndex(userId, storage, true);
      }
    } else {
      const docs = await index.listForUser(userId);
      if (docs.some((doc) => !doc.embedding)) {
        await rebuildVaultSearchIndex(userId, storage, index, { embeddingsEnabled: true });
      }
    }
  }
}