import type { VaultStorage } from "@/types/vault";
import { MemoryVaultSearchIndex } from "@/lib/vault/retrieval/memory-search-index";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";

/** In-memory vault storage for unit tests and local adapters. */
export class InMemoryVaultStorage implements VaultStorage {
  private readonly notes = new Map<string, string>();
  private readonly noteUpdatedAt = new Map<string, number>();
  private readonly searchIndex = new MemoryVaultSearchIndex();

  /** Remove all notes (for test isolation). */
  clear(): void {
    this.notes.clear();
    this.noteUpdatedAt.clear();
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
    const key = vaultStorageKey(userId, normalizedPath);
    const updatedAt = Date.now();
    this.notes.set(key, content);
    this.noteUpdatedAt.set(key, updatedAt);
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
      embeddingsEnabled: false,
      updatedAt,
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const key = vaultStorageKey(userId, normalizedPath);
    this.notes.delete(key);
    this.noteUpdatedAt.delete(key);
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

  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const prefix = `${userId}\0`;
    const rows: { path: string; updatedAt: number }[] = [];
    for (const key of this.notes.keys()) {
      if (!key.startsWith(prefix)) continue;
      rows.push({
        path: key.slice(prefix.length),
        updatedAt: this.noteUpdatedAt.get(key) ?? 0,
      });
    }
    return rows;
  }
}