import type { VaultStorage } from "@/types/vault";
import { buildSearchDocument } from "./search-document";
import { upsertSearchIndexDocument } from "./search-index-upsert";
import type { VaultSearchIndex, VaultSearchIndexProvider } from "./types";
import { vaultStorageProvidesSearchIndex } from "./types";

export async function syncSearchIndexAfterWrite(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
  options: { embeddingsEnabled?: boolean; updatedAt?: number },
): Promise<void> {
  if (!vaultStorageProvidesSearchIndex(storage)) return;
  const index = storage.getSearchIndex();
  await upsertSearchDocument(index, userId, path, content, options);
}

export async function syncSearchIndexAfterDelete(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<void> {
  if (!vaultStorageProvidesSearchIndex(storage)) return;
  await storage.getSearchIndex().remove(userId, path);
}

export async function upsertSearchDocument(
  index: VaultSearchIndex,
  userId: string,
  path: string,
  content: string,
  options: { embeddingsEnabled?: boolean; updatedAt?: number },
): Promise<void> {
  const doc = buildSearchDocument(userId, path, content, options);
  if (!doc) {
    await index.remove(userId, path);
    return;
  }
  await upsertSearchIndexDocument(index, doc);
}

export function getSearchIndexFromStorage(storage: VaultStorage): VaultSearchIndex | undefined {
  if (vaultStorageProvidesSearchIndex(storage)) {
    return storage.getSearchIndex();
  }
  return undefined;
}