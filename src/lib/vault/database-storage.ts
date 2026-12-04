import type { VaultStorage } from "@/types/vault";
import { getDb } from "@/db";
import { vaultNotes } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { PostgresVaultSearchIndex } from "@/lib/vault/retrieval/postgres-search-index";
import { deriveVaultNoteFields } from "@/lib/vault/retrieval/vault-derived-fields";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { normalizeVaultPath } from "./paths";
import { VaultPersistenceUnavailableError } from "./errors";

type DbResolver = typeof getDb;

/** PostgreSQL-backed vault storage (default production implementation). */
export class DatabaseVaultStorage implements VaultStorage {
  private readonly searchIndex = new PostgresVaultSearchIndex();

  constructor(private readonly resolveDb: DbResolver = getDb) {}

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      throw new VaultPersistenceUnavailableError();
    }
    return db;
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const result = await db
      .select({ content: vaultNotes.content })
      .from(vaultNotes)
      .where(
        and(
          eq(vaultNotes.userId, userId),
          eq(vaultNotes.path, normalizedPath),
        ),
      )
      .limit(1);
    return result[0]?.content ?? null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);

    const derived = deriveVaultNoteFields(content, { embeddingsEnabled: false });

    await db
      .insert(vaultNotes)
      .values({
        userId,
        path: normalizedPath,
        content,
        title: derived.title,
        tags: derived.tags,
        noteType: derived.noteType,
        wikilinks: derived.wikilinks,
        wordCount: derived.wordCount,
        searchBody: derived.searchBody,
        embeddingJson: derived.embeddingJson,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [vaultNotes.userId, vaultNotes.path],
        set: {
          content,
          title: derived.title,
          tags: derived.tags,
          noteType: derived.noteType,
          wikilinks: derived.wikilinks,
          wordCount: derived.wordCount,
          searchBody: derived.searchBody,
          embeddingJson: derived.embeddingJson,
          updatedAt: new Date(),
        },
      });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    await db
      .delete(vaultNotes)
      .where(
        and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
      );
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    const db = await this.requireDb();
    const normalizedDirectory = directory ? normalizeVaultPath(directory) : "";
    const directoryPrefix = normalizedDirectory.replace(/\.md$/, "").replace(/\/$/, "");

    const results = await db
      .select({ path: vaultNotes.path })
      .from(vaultNotes)
      .where(eq(vaultNotes.userId, userId));

    let paths = results.map((r) => normalizeVaultPath(r.path));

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

    return paths;
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const result = await db
      .select({ id: vaultNotes.id })
      .from(vaultNotes)
      .where(
        and(
          eq(vaultNotes.userId, userId),
          eq(vaultNotes.path, normalizedPath),
        ),
      )
      .limit(1);
    return result.length > 0;
  }
}