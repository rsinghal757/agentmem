import type { VaultStorage } from "@/types/vault";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";

/** In-memory vault storage for unit tests and local adapters. */
export class InMemoryVaultStorage implements VaultStorage {
  private readonly notes = new Map<string, string>();

  /** Remove all notes (for test isolation). */
  clear(): void {
    this.notes.clear();
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    return this.notes.get(vaultStorageKey(userId, filePath)) ?? null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    this.notes.set(vaultStorageKey(userId, filePath), content);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    this.notes.delete(vaultStorageKey(userId, filePath));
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