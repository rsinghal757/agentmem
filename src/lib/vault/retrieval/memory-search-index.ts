import { vaultStorageKey } from "@/lib/vault/storage-keys";
import {
  acceptIncrementalIndexWrite,
  acceptRebuildIndexWrite,
  nextIncrementalIndexVersion,
} from "./search-index-cas";
import { VAULT_SEARCH_INDEX_VERSION } from "./search-index-version";
import type {
  VaultSearchDocument,
  VaultSearchIndex,
  VaultSearchIndexWriteOutcome,
} from "./types";

function indexKey(userId: string, path: string): string {
  return vaultStorageKey(userId, path);
}

/** In-memory search index for unit tests and hosted adapters. */
export class MemoryVaultSearchIndex implements VaultSearchIndex {
  private readonly docs = new Map<string, VaultSearchDocument>();
  private readonly backfillComplete = new Map<string, number>();

  clear(): void {
    this.docs.clear();
    this.backfillComplete.clear();
  }

  async upsert(doc: VaultSearchDocument): Promise<void> {
    this.docs.set(indexKey(doc.userId, doc.path), doc);
  }

  async compareAndSetIncremental(
    doc: VaultSearchDocument,
  ): Promise<VaultSearchIndexWriteOutcome> {
    const key = indexKey(doc.userId, doc.path);
    const existing = this.docs.get(key) ?? null;
    if (!acceptIncrementalIndexWrite(existing, doc)) {
      return "skipped";
    }
    const stored: VaultSearchDocument = {
      ...doc,
      indexVersion: nextIncrementalIndexVersion(existing),
    };
    this.docs.set(key, stored);
    return "written";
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
    const key = indexKey(doc.userId, doc.path);
    const existing = this.docs.get(key) ?? null;
    if (!acceptRebuildIndexWrite(existing, doc, snapshot)) {
      return "skipped";
    }
    this.docs.set(key, {
      ...doc,
      indexVersion: existing?.indexVersion ?? 0,
      contentHash: snapshot.contentHash,
    });
    return "written";
  }

  async getDocument(userId: string, path: string): Promise<VaultSearchDocument | null> {
    return this.docs.get(indexKey(userId, path)) ?? null;
  }

  async remove(userId: string, path: string): Promise<void> {
    this.docs.delete(indexKey(userId, path));
  }

  async removeAllForUser(userId: string): Promise<void> {
    const prefix = `${userId}\0`;
    for (const key of [...this.docs.keys()]) {
      if (key.startsWith(prefix)) {
        this.docs.delete(key);
      }
    }
    await this.clearSearchIndexBackfillComplete(userId);
  }

  async listForUser(userId: string): Promise<VaultSearchDocument[]> {
    const prefix = `${userId}\0`;
    const results: VaultSearchDocument[] = [];
    for (const [key, doc] of this.docs.entries()) {
      if (key.startsWith(prefix)) {
        results.push(doc);
      }
    }
    return results;
  }

  async isSearchIndexBackfillComplete(userId: string): Promise<boolean> {
    const version = this.backfillComplete.get(userId);
    return version === VAULT_SEARCH_INDEX_VERSION;
  }

  async markSearchIndexBackfillComplete(userId: string): Promise<void> {
    this.backfillComplete.set(userId, VAULT_SEARCH_INDEX_VERSION);
  }

  async clearSearchIndexBackfillComplete(userId: string): Promise<void> {
    this.backfillComplete.delete(userId);
  }
}