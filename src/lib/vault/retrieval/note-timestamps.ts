import type { VaultStorage } from "@/types/vault";
import { parseFrontmatter } from "@/lib/vault/markdown";

export interface VaultNoteTimestampRow {
  path: string;
  updatedAt: number;
}

export interface VaultStorageWithNoteTimestamps extends VaultStorage {
  listWithUpdatedAt(userId: string): Promise<VaultNoteTimestampRow[]>;
}

export function vaultStorageProvidesNoteTimestamps(
  storage: VaultStorage,
): storage is VaultStorageWithNoteTimestamps {
  return typeof (storage as VaultStorageWithNoteTimestamps).listWithUpdatedAt === "function";
}

export function frontmatterUpdatedAtMs(content: string): number | undefined {
  const frontmatter = parseFrontmatter(content);
  if (!frontmatter?.updated) return undefined;
  const parsed = Date.parse(frontmatter.updated);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Resolve modification time for ranking (storage metadata preferred over frontmatter). */
export async function resolveVaultNoteUpdatedAt(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
  updatedAtByPath: Map<string, number>,
): Promise<number> {
  const fromMap = updatedAtByPath.get(path);
  if (typeof fromMap === "number" && fromMap > 0) {
    return fromMap;
  }

  const fromFrontmatter = frontmatterUpdatedAtMs(content);
  if (typeof fromFrontmatter === "number" && fromFrontmatter > 0) {
    return fromFrontmatter;
  }

  if (vaultStorageProvidesNoteTimestamps(storage)) {
    const rows = await storage.listWithUpdatedAt(userId);
    const match = rows.find((row) => row.path === path);
    if (match && match.updatedAt > 0) {
      return match.updatedAt;
    }
  }

  throw new Error(`Missing updatedAt for vault note: ${path}`);
}

export async function loadVaultUpdatedAtMap(
  storage: VaultStorage,
  userId: string,
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!vaultStorageProvidesNoteTimestamps(storage)) {
    return map;
  }
  const rows = await storage.listWithUpdatedAt(userId);
  for (const row of rows) {
    map.set(row.path, row.updatedAt);
  }
  return map;
}