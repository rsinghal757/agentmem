import { MemoryVaultSearchIndex } from "@/lib/vault/retrieval/memory-search-index";
import type { VaultSearchIndex, VaultSearchIndexWriteOutcome } from "@/lib/vault/retrieval/types";
import { vaultStorageProvidesSearchIndex } from "@/lib/vault/retrieval/types";
import type { VaultStorage } from "@/types/vault";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import { readVaultRetrievalSettings } from "@/lib/vault/retrieval/settings";
import type { VaultSearchDocument } from "@/lib/vault/retrieval/types";

/** Volatile decrypted search index — never persisted when vault encryption is enabled. */
export function createVolatileVaultSearchIndex(): MemoryVaultSearchIndex {
  return new MemoryVaultSearchIndex();
}

/** Hides decrypted index entries while the vault session is locked. */
export class GuardedVolatileVaultSearchIndex implements VaultSearchIndex {
  constructor(
    private readonly inner: MemoryVaultSearchIndex,
    private readonly isUnlocked: () => boolean,
  ) {}

  clear(): void {
    this.inner.clear();
  }

  async upsert(doc: VaultSearchDocument): Promise<void> {
    if (!this.isUnlocked()) return;
    await this.inner.upsert(doc);
  }

  async compareAndSetIncremental(doc: VaultSearchDocument): Promise<VaultSearchIndexWriteOutcome> {
    if (!this.isUnlocked()) return "skipped";
    return this.inner.compareAndSetIncremental(doc);
  }

  async compareAndSetFromRebuild(
    doc: VaultSearchDocument,
    snapshot: {
      contentHash: string;
      updatedAt: number;
      content: string;
      indexVersion: number;
    },
  ): Promise<VaultSearchIndexWriteOutcome> {
    if (!this.isUnlocked()) return "skipped";
    return this.inner.compareAndSetFromRebuild(doc, snapshot);
  }

  async getDocument(userId: string, path: string): Promise<VaultSearchDocument | null> {
    if (!this.isUnlocked()) return null;
    return this.inner.getDocument(userId, path);
  }

  async remove(userId: string, path: string): Promise<void> {
    await this.inner.remove(userId, path);
  }

  async removeAllForUser(userId: string): Promise<void> {
    await this.inner.removeAllForUser(userId);
  }

  async listForUser(userId: string): Promise<VaultSearchDocument[]> {
    if (!this.isUnlocked()) return [];
    return this.inner.listForUser(userId);
  }

  async isSearchIndexBackfillComplete(userId: string): Promise<boolean> {
    return this.inner.isSearchIndexBackfillComplete(userId);
  }

  async markSearchIndexBackfillComplete(userId: string): Promise<void> {
    await this.inner.markSearchIndexBackfillComplete(userId);
  }

  async clearSearchIndexBackfillComplete(userId: string): Promise<void> {
    await this.inner.clearSearchIndexBackfillComplete(userId);
  }
}

/** Remove persisted search docs/embeddings from underlying IDB (encryption at-rest). */
export async function purgePersistedVaultSearchIndex(
  inner: VaultStorage,
  userId: string,
): Promise<void> {
  if (!vaultStorageProvidesSearchIndex(inner)) return;
  await inner.getSearchIndex().removeAllForUser(userId);
}

export async function syncVolatileEncryptedSearchDocument(
  volatileIndex: VaultSearchIndex,
  inner: VaultStorage,
  userId: string,
  path: string,
  plaintext: string,
  updatedAt?: number,
): Promise<void> {
  const retrieval = readVaultRetrievalSettings();
  await upsertSearchDocument(volatileIndex, userId, path, plaintext, {
    updatedAt: updatedAt ?? Date.now(),
    embeddingsEnabled: retrieval.localEmbeddingsEnabled,
  });
  if (vaultStorageProvidesSearchIndex(inner)) {
    await inner.getSearchIndex().remove(userId, path);
  }
}

export async function removeEncryptedSearchArtifacts(
  volatileIndex: VaultSearchIndex,
  inner: VaultStorage,
  userId: string,
  path: string,
): Promise<void> {
  await volatileIndex.remove(userId, path);
  if (vaultStorageProvidesSearchIndex(inner)) {
    await inner.getSearchIndex().remove(userId, path);
  }
}

/** Serialize all search_docs values for leak audits (IndexedDB tests). */
export async function dumpPersistedSearchIndexJson(
  inner: VaultStorage,
  userId: string,
): Promise<string> {
  if (!vaultStorageProvidesSearchIndex(inner)) return "[]";
  const docs = await inner.getSearchIndex().listForUser(userId);
  return JSON.stringify(docs);
}