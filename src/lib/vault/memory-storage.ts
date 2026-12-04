import type { VaultStorage } from "@/types/vault";
import { MemoryVaultSearchIndex } from "@/lib/vault/retrieval/memory-search-index";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";

/** In-memory vault storage for unit tests and local adapters. */
export class InMemoryVaultStorage implements VaultStorage {
  private readonly notes = new Map<string, string>();
  private readonly searchIndex = new MemoryVaultSearchIndex();

  /** Remove all notes (for test isolation). */
  clear(): void {
    this.notes.clear();
    this.searchIndex.clear();
  }

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    return this.notes.get(vaultStorageKey(userId, filePath)) ?? null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    this.notes.set(vaultStorageKey(userId, normalizedPath), content);
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
      embeddingsEnabled: false,
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    this.notes.delete(vaultStorageKey(userId, normalizedPath));
    await this.searchIndex.remove(userId, normalizedPath);
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    const prefix = `${userId}\0`;
    const paths: string[] = [];
    for (const key of this.notes.keys()) {
      if (!key.startsWith(prefix)) continue;
      paths.push(key.slice(prefix.length));
    }

    return filterVaultListedPaths(paths, directory, recursive).sort();
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    return this.notes.has(vaultStorageKey(userId, filePath));
  }
}