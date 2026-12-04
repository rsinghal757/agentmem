import { vaultStorageKey } from "@/lib/vault/storage-keys";
import type { VaultSearchDocument, VaultSearchIndex } from "./types";

function indexKey(userId: string, path: string): string {
  return vaultStorageKey(userId, path);
}

/** In-memory search index for unit tests and hosted adapters. */
export class MemoryVaultSearchIndex implements VaultSearchIndex {
  private readonly docs = new Map<string, VaultSearchDocument>();

  clear(): void {
    this.docs.clear();
  }

  async upsert(doc: VaultSearchDocument): Promise<void> {
    this.docs.set(indexKey(doc.userId, doc.path), doc);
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
}