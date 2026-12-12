import { getDb } from "@/db";
import { vaultNotes } from "@/db/schema";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { extractBody, extractHeadings } from "@/lib/vault/markdown";
import { parseEmbeddingJson } from "./embeddings";
import { hashVaultNoteContent } from "./content-hash";
import { deriveVaultNoteFields } from "./vault-derived-fields";
import type {
  VaultSearchDocument,
  VaultSearchIndex,
  VaultSearchIndexWriteOutcome,
} from "./types";

type VaultNoteSearchRow = {
  path: string;
  title: string | null;
  tags: string | null;
  noteType: string | null;
  searchBody: string | null;
  content: string;
  wikilinks: string | null;
  wordCount: number | null;
  updatedAt: Date | null;
  embeddingJson: string | null;
};

function mapVaultNoteRowToSearchDocument(
  userId: string,
  row: VaultNoteSearchRow,
): VaultSearchDocument | null {
  if (!row.path.endsWith(".md")) return null;
  if (isEncryptedNoteEnvelope(row.content)) return null;

  const tags = row.tags ? row.tags.split(",").filter(Boolean) : [];
  const wikilinks = row.wikilinks ? row.wikilinks.split(",").filter(Boolean) : [];
  const corpus =
    row.searchBody ?? [row.title ?? "", tags.join(" ")].join("\n").toLowerCase();
  const updatedAt = row.updatedAt ? row.updatedAt.getTime() : Date.now();

  const body = extractBody(row.content);
  const headings = extractHeadings(row.content);
  const pathTokens = row.path
    .replace(/\.md$/i, "")
    .split("/")
    .filter(Boolean)
    .join(" ");
  const enrichedCorpus =
    row.searchBody ??
    [row.path, pathTokens, row.title ?? "", tags.join(" "), headings.join(" "), body]
      .join("\n")
      .toLowerCase();

  return {
    userId,
    path: row.path,
    title: row.title,
    tags,
    type: row.noteType,
    corpus: enrichedCorpus || corpus,
    body,
    headings,
    wikilinks,
    updatedAt,
    wordCount: row.wordCount ?? 0,
    contentHash: hashVaultNoteContent(row.content),
    indexVersion: 0,
    embedding: parseEmbeddingJson(row.embeddingJson),
  };
}

/** Read-only search index view over PostgreSQL derived columns. */
export class PostgresVaultSearchIndex implements VaultSearchIndex {
  async upsert(_doc: VaultSearchDocument): Promise<void> {
    // Maintained synchronously in DatabaseVaultStorage.write.
  }

  async compareAndSetIncremental(
    _doc: VaultSearchDocument,
  ): Promise<VaultSearchIndexWriteOutcome> {
    // Hosted incremental search columns are updated in DatabaseVaultStorage.write.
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
    const db = await getDb();
    if (!db) return "skipped";

    const derived = deriveVaultNoteFields(snapshot.content, {
      embeddingsEnabled: Boolean(doc.embedding && doc.embedding.length > 0),
      path: doc.path,
    });
    const snapshotUpdatedAt = new Date(snapshot.updatedAt);

    const rows = await db
      .update(vaultNotes)
      .set({
        title: derived.title,
        tags: derived.tags,
        noteType: derived.noteType,
        wikilinks: derived.wikilinks,
        wordCount: derived.wordCount,
        searchBody: derived.searchBody,
        embeddingJson: derived.embeddingJson,
      })
      .where(
        and(
          eq(vaultNotes.userId, doc.userId),
          eq(vaultNotes.path, doc.path),
          eq(vaultNotes.content, snapshot.content),
          lte(vaultNotes.updatedAt, snapshotUpdatedAt),
        ),
      )
      .returning({ id: vaultNotes.id });

    return rows.length > 0 ? "written" : "skipped";
  }

  async getDocument(userId: string, path: string): Promise<VaultSearchDocument | null> {
    const db = await getDb();
    if (!db) return null;

    const rows = await db
      .select({
        path: vaultNotes.path,
        title: vaultNotes.title,
        tags: vaultNotes.tags,
        noteType: vaultNotes.noteType,
        searchBody: vaultNotes.searchBody,
        content: vaultNotes.content,
        wikilinks: vaultNotes.wikilinks,
        wordCount: vaultNotes.wordCount,
        updatedAt: vaultNotes.updatedAt,
        embeddingJson: vaultNotes.embeddingJson,
      })
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, path)))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return mapVaultNoteRowToSearchDocument(userId, row);
  }

  async remove(_userId: string, _path: string): Promise<void> {
    // Row deletion removes derived fields with the note.
  }

  async removeAllForUser(_userId: string): Promise<void> {
    // Caller deletes notes explicitly.
  }

  async isSearchIndexBackfillComplete(userId: string): Promise<boolean> {
    const db = await getDb();
    if (!db) return true;

    const missing = await db
      .select({ id: vaultNotes.id })
      .from(vaultNotes)
      .where(
        and(
          eq(vaultNotes.userId, userId),
          sql`${vaultNotes.path} LIKE '%.md'`,
          isNull(vaultNotes.searchBody),
        ),
      )
      .limit(1);

    return missing.length === 0;
  }

  async markSearchIndexBackfillComplete(_userId: string): Promise<void> {
    // Completion is derived from populated `search_body` columns.
  }

  async clearSearchIndexBackfillComplete(_userId: string): Promise<void> {
    // No separate marker; use refreshSearchDerivedFields to repopulate columns.
  }

  async listForUser(userId: string): Promise<VaultSearchDocument[]> {
    const db = await getDb();
    if (!db) return [];

    const rows = await db
      .select({
        path: vaultNotes.path,
        title: vaultNotes.title,
        tags: vaultNotes.tags,
        noteType: vaultNotes.noteType,
        searchBody: vaultNotes.searchBody,
        content: vaultNotes.content,
        wikilinks: vaultNotes.wikilinks,
        wordCount: vaultNotes.wordCount,
        updatedAt: vaultNotes.updatedAt,
        embeddingJson: vaultNotes.embeddingJson,
      })
      .from(vaultNotes)
      .where(eq(vaultNotes.userId, userId));

    const docs: VaultSearchDocument[] = [];

    for (const row of rows) {
      const doc = mapVaultNoteRowToSearchDocument(userId, row);
      if (doc) docs.push(doc);
    }

    return docs;
  }
}