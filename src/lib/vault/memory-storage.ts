import type { VaultStorage } from "@/types/vault";
import { normalizeVaultPath } from "./paths";

function storageKey(userId: string, path: string): string {
  return `${userId}\0${normalizeVaultPath(path)}`;
}

/** In-memory vault storage for unit tests and local adapters. */
export class InMemoryVaultStorage implements VaultStorage {
  private readonly notes = new Map<string, string>();

  /** Remove all notes (for test isolation). */
  clear(): void {
    this.notes.clear();
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    return this.notes.get(storageKey(userId, filePath)) ?? null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    this.notes.set(storageKey(userId, filePath), content);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    this.notes.delete(storageKey(userId, filePath));
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    const normalizedDirectory = directory ? normalizeVaultPath(directory) : "";
    const directoryPrefix = normalizedDirectory.replace(/\.md$/, "").replace(/\/$/, "");

    const prefix = `${userId}\0`;
    let paths: string[] = [];
    for (const key of this.notes.keys()) {
      if (!key.startsWith(prefix)) continue;
      const path = key.slice(prefix.length);
      paths.push(path);
    }

    if (directoryPrefix) {
      const dirPrefix = `${directoryPrefix}/`;
      paths = paths.filter((p) => p.startsWith(dirPrefix));
    }

    if (!recursive) {
      const dirSet = new Set<string>();
      paths = paths
        .map((p) => {
          const relative = directoryPrefix ? p.slice(directoryPrefix.length + 1) : p;
          const firstPart = relative.split("/")[0];
          return directoryPrefix ? `${directoryPrefix}/${firstPart}` : firstPart;
        })
        .filter((p) => {
          if (!dirSet.has(p)) {
            dirSet.add(p);
            return true;
          }
          return false;
        });
    }

    return paths.sort();
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    return this.notes.has(storageKey(userId, filePath));
  }
}