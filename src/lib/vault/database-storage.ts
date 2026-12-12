import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  RevisionOperation,
  VaultNoteSnapshot,
} from "@/types/vault";
import { PostgresVaultSearchIndex } from "@/lib/vault/retrieval/postgres-search-index";
import { isVaultNoteContentMissing } from "@/lib/vault/retrieval/vault-note-content";
import {
  deriveStoredVaultNoteFields,
  deriveVaultNoteFields,
} from "@/lib/vault/retrieval/vault-derived-fields";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { getDb } from "@/db";
import { vaultNoteRevisions, vaultNotes } from "@/db/schema";
import { and, asc, eq, isNotNull, not, notInArray, sql } from "drizzle-orm";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import {
  HostedPlaintextPurgeBlockedError,
  isHostedNoteRowSealed,
} from "./hosted-seal-state";
import { normalizeVaultPath } from "./paths";
import { VaultPersistenceUnavailableError } from "./errors";
import {
  assertRestorePathAvailable,
  createNoteRevision,
  newNoteId,
  resolveRestoreContent,
  revisionAfterPathUpsert,
  revisionParentIds,
  headFromRevisionGraph,
  resolveParentHeadForRestore,
  restoreDestinationPath,
} from "./note-revision-engine";
import {
  acquireVaultMutationLocks,
  lockVaultNoteRowsForUpdate,
  peekVaultNoteRows,
} from "./database-storage-locks";
import {
  acquireVaultMutationAdvisoryLocks,
  sortedUnique,
} from "./vault-postgres-locks";

export { ensureVaultNotesSearchIndexSchema } from "./database-search-schema";

type DbResolver = typeof getDb;
type DbClient = NonNullable<Awaited<ReturnType<DbResolver>>>;
type DbTransaction = Parameters<Parameters<DbClient["transaction"]>[0]>[0];

function parseParentRevisionIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function rowToRevision(row: typeof vaultNoteRevisions.$inferSelect): NoteRevision {
  return {
    revisionId: row.revisionId,
    noteId: row.noteId,
    parentRevisionIds: parseParentRevisionIds(row.parentRevisionIds),
    operation: row.operation as RevisionOperation,
    markdown: row.content,
    path: row.path,
    timestamp: row.createdAt?.getTime() ?? Date.now(),
    schemaVersion: row.schemaVersion ?? 1,
    meta: row.meta ? (JSON.parse(row.meta) as Record<string, unknown>) : undefined,
  };
}

function rowToHead(row: typeof vaultNotes.$inferSelect): NoteHead {
  return {
    userId: row.userId,
    noteId: row.noteId,
    path: row.path,
    currentRevisionId: row.currentRevisionId,
    createdAt: row.createdAt?.getTime() ?? Date.now(),
    updatedAt: row.updatedAt?.getTime() ?? Date.now(),
    deleted: false,
  };
}

/** Internal: abort dual-CAS txn after revision wrote but note CAS missed. */
class DualCasNoteConflictError extends Error {
  constructor() {
    super("dual_cas_note_conflict");
    this.name = "DualCasNoteConflictError";
  }
}

/** Internal: abort dual-CAS txn when the note row is missing after revision wrote. */
class DualCasNoteMissingError extends Error {
  constructor() {
    super("dual_cas_note_missing");
    this.name = "DualCasNoteMissingError";
  }
}

/** PostgreSQL-backed vault storage with stable note ids and revision history. */
export class DatabaseVaultStorage implements RevisionCapableVaultStorage {
  private readonly searchIndex = new PostgresVaultSearchIndex();

  constructor(private readonly resolveDb: DbResolver = getDb) {}

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  private searchDerivedColumns(
    content: string,
    embeddingsEnabled = false,
    path = "note.md",
  ) {
    return deriveStoredVaultNoteFields(content, { embeddingsEnabled, path });
  }

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      throw new VaultPersistenceUnavailableError();
    }
    return db;
  }

  private async insertRevisionInTx(
    tx: DbTransaction,
    userId: string,
    revision: NoteRevision,
  ): Promise<void> {
    await tx.insert(vaultNoteRevisions).values({
      revisionId: revision.revisionId,
      userId,
      noteId: revision.noteId,
      parentRevisionIds: JSON.stringify(revision.parentRevisionIds),
      operation: revision.operation,
      content: revision.markdown,
      path: revision.path,
      schemaVersion: revision.schemaVersion,
      meta: revision.meta ? JSON.stringify(revision.meta) : null,
      createdAt: new Date(revision.timestamp),
    });
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(path);
    const result = await db
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)))
      .limit(1);
    return result[0] ? rowToHead(result[0]) : null;
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    const db = await this.requireDb();
    const result = await db
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.noteId, noteId)))
      .limit(1);
    if (result[0]) {
      return rowToHead(result[0]);
    }

    const revisions = await this.listRevisions(userId, noteId);
    return headFromRevisionGraph(userId, noteId, revisions);
  }

  async listNoteHeads(userId: string): Promise<NoteHead[]> {
    const db = await this.requireDb();
    const rows = await db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.userId, userId));
    return rows.map(rowToHead);
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    const db = await this.requireDb();
    const rows = await db
      .select()
      .from(vaultNoteRevisions)
      .where(and(eq(vaultNoteRevisions.userId, userId), eq(vaultNoteRevisions.noteId, noteId)))
      .orderBy(asc(vaultNoteRevisions.createdAt));
    return rows.map(rowToRevision);
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    const db = await this.requireDb();
    const result = await db
      .select()
      .from(vaultNoteRevisions)
      .where(
        and(
          eq(vaultNoteRevisions.userId, userId),
          eq(vaultNoteRevisions.revisionId, revisionId),
        ),
      )
      .limit(1);
    return result[0] ? rowToRevision(result[0]) : null;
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

  /**
   * Single SELECT of content + revision head fields (atomic statement).
   * Avoids torn reads vs separate `read` then `getNoteHead` queries.
   */
  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(path);
    const result = await db
      .select({
        content: vaultNotes.content,
        noteId: vaultNotes.noteId,
        currentRevisionId: vaultNotes.currentRevisionId,
        createdAt: vaultNotes.createdAt,
        updatedAt: vaultNotes.updatedAt,
        path: vaultNotes.path,
      })
      .from(vaultNotes)
      .where(
        and(
          eq(vaultNotes.userId, userId),
          eq(vaultNotes.path, normalizedPath),
        ),
      )
      .limit(1);
    const row = result[0];
    if (!row) return null;
    return {
      content: row.content,
      noteId: row.noteId,
      currentRevisionId: row.currentRevisionId,
      createdAt: row.createdAt?.getTime() ?? Date.now(),
      updatedAt: row.updatedAt?.getTime() ?? Date.now(),
      path: row.path,
    };
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();

    await db.transaction(async (tx) => {
      const peek = await peekVaultNoteRows(tx, userId, { paths: [normalizedPath] });

      if (peek.noteIds.length > 0) {
        const { byPath } = await acquireVaultMutationLocks(tx, userId, {
          paths: [normalizedPath],
        });
        const existing = byPath.get(normalizedPath);
        if (existing) {
          const head = rowToHead(existing);
          const revision = createNoteRevision({
            noteId: head.noteId,
            path: normalizedPath,
            markdown: content,
            operation: "update",
            parentRevisionIds: revisionParentIds(head),
          });
          const derived = this.searchDerivedColumns(content, false, normalizedPath);
          const updated = await tx
            .update(vaultNotes)
            .set({
              content,
              currentRevisionId: revision.revisionId,
              updatedAt: new Date(),
              title: derived.title,
              tags: derived.tags,
              noteType: derived.noteType,
              wikilinks: derived.wikilinks,
              wordCount: derived.wordCount,
              searchBody: derived.searchBody,
              embeddingJson: derived.embeddingJson,
            })
            .where(eq(vaultNotes.id, existing.id))
            .returning();
          if (updated.length > 0) {
            await this.insertRevisionInTx(tx, userId, revision);
            return;
          }
        }
      }

      const proposedNoteId = newNoteId();
      await acquireVaultMutationAdvisoryLocks(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });
      await lockVaultNoteRowsForUpdate(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });

      const createDerived = this.searchDerivedColumns(content, false, normalizedPath);
      const upserted = await tx
        .insert(vaultNotes)
        .values({
          userId,
          noteId: proposedNoteId,
          currentRevisionId: null,
          path: normalizedPath,
          content,
          title: createDerived.title,
          tags: createDerived.tags,
          noteType: createDerived.noteType,
          wikilinks: createDerived.wikilinks,
          wordCount: createDerived.wordCount,
          searchBody: createDerived.searchBody,
          embeddingJson: createDerived.embeddingJson,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .onConflictDoUpdate({
          target: [vaultNotes.userId, vaultNotes.path],
          set: {
            content,
            title: createDerived.title,
            tags: createDerived.tags,
            noteType: createDerived.noteType,
            wikilinks: createDerived.wikilinks,
            wordCount: createDerived.wordCount,
            searchBody: createDerived.searchBody,
            embeddingJson: createDerived.embeddingJson,
            updatedAt: new Date(now),
          },
        })
        .returning();

      const row = upserted[0]!;
      if (row.noteId !== proposedNoteId) {
        await acquireVaultMutationAdvisoryLocks(tx, userId, { noteIds: [row.noteId] });
      }

      const revision = revisionAfterPathUpsert({
        proposedNoteId,
        winningNoteId: row.noteId,
        winningCurrentRevisionId: row.currentRevisionId,
        path: normalizedPath,
        markdown: content,
      });

      const headUpdated = await tx
        .update(vaultNotes)
        .set({ currentRevisionId: revision.revisionId })
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
        )
        .returning();
      if (headUpdated.length > 0) {
        await this.insertRevisionInTx(tx, userId, revision);
      }
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);

    await db.transaction(async (tx) => {
      const { byPath } = await acquireVaultMutationLocks(tx, userId, {
        paths: [normalizedPath],
      });
      const existing = byPath.get(normalizedPath);
      if (!existing) return;

      const head = rowToHead(existing);
      const revision = createNoteRevision({
        noteId: head.noteId,
        path: normalizedPath,
        markdown: existing.content,
        operation: "delete",
        parentRevisionIds: revisionParentIds(head),
      });
      const removed = await tx
        .delete(vaultNotes)
        .where(eq(vaultNotes.id, existing.id))
        .returning();
      if (removed.length > 0) {
        await this.insertRevisionInTx(tx, userId, revision);
      }
    });
  }

  /**
   * Atomic create-only insert. Never overwrites an existing live note path.
   * Uses a transaction + row lock and a conditional insert (no upsert).
   */
  async writeCreateOnly(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();
    let outcome: "created" | "already_exists" = "already_exists";

    await db.transaction(async (tx) => {
      const proposedNoteId = newNoteId();
      await acquireVaultMutationAdvisoryLocks(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });
      await lockVaultNoteRowsForUpdate(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });

      const locked = await peekVaultNoteRows(tx, userId, { paths: [normalizedPath] });
      if (locked.noteIds.length > 0) {
        outcome = "already_exists";
        return;
      }

      const createDerived = this.searchDerivedColumns(content, false, normalizedPath);
      const revision = createNoteRevision({
        noteId: proposedNoteId,
        path: normalizedPath,
        markdown: content,
        operation: "create",
        parentRevisionIds: [],
      });

      try {
        const inserted = await tx
          .insert(vaultNotes)
          .values({
            userId,
            noteId: proposedNoteId,
            currentRevisionId: revision.revisionId,
            path: normalizedPath,
            content,
            title: createDerived.title,
            tags: createDerived.tags,
            noteType: createDerived.noteType,
            wikilinks: createDerived.wikilinks,
            wordCount: createDerived.wordCount,
            searchBody: createDerived.searchBody,
            embeddingJson: createDerived.embeddingJson,
            createdAt: new Date(now),
            updatedAt: new Date(now),
          })
          .returning();
        if (inserted.length === 0) {
          outcome = "already_exists";
          return;
        }
        await this.insertRevisionInTx(tx, userId, revision);
        outcome = "created";
      } catch (error) {
        // Unique (user_id, path) race — treat as already exists, never overwrite.
        const message = error instanceof Error ? error.message : String(error);
        if (
          /vault_notes_user_path_unique|duplicate key|unique constraint/i.test(
            message,
          )
        ) {
          outcome = "already_exists";
          return;
        }
        throw error;
      }
    });

    return outcome;
  }

  async writeWithExpectedRevision(
    userId: string,
    filePath: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();
    let outcome: "written" | "conflict" = "conflict";

    await db.transaction(async (tx) => {
      const peek = await peekVaultNoteRows(tx, userId, { paths: [normalizedPath] });
      if (peek.noteIds.length > 0) {
        const { byPath } = await acquireVaultMutationLocks(tx, userId, {
          paths: [normalizedPath],
        });
        const existing = byPath.get(normalizedPath);
        if (existing) {
          const head = rowToHead(existing);
          if (head.currentRevisionId !== expectedRevisionId) {
            outcome = "conflict";
            return;
          }
          const revision = createNoteRevision({
            noteId: head.noteId,
            path: normalizedPath,
            markdown: content,
            operation: "update",
            parentRevisionIds: revisionParentIds(head),
          });
          const derived = this.searchDerivedColumns(content);
          const updated = await tx
            .update(vaultNotes)
            .set({
              content,
              currentRevisionId: revision.revisionId,
              updatedAt: new Date(),
              title: derived.title,
              tags: derived.tags,
              noteType: derived.noteType,
              wikilinks: derived.wikilinks,
              wordCount: derived.wordCount,
              searchBody: derived.searchBody,
              embeddingJson: derived.embeddingJson,
            })
            .where(eq(vaultNotes.id, existing.id))
            .returning();
          if (updated.length > 0) {
            await this.insertRevisionInTx(tx, userId, revision);
            outcome = "written";
          }
          return;
        }
      }

      // Create path: expectedRevisionId must be null (no live head).
      if (expectedRevisionId !== null) {
        outcome = "conflict";
        return;
      }

      const proposedNoteId = newNoteId();
      await acquireVaultMutationAdvisoryLocks(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });
      await lockVaultNoteRowsForUpdate(tx, userId, {
        paths: [normalizedPath],
        noteIds: [proposedNoteId],
      });

      // Re-check after lock — another writer may have created the note.
      const locked = await peekVaultNoteRows(tx, userId, { paths: [normalizedPath] });
      if (locked.noteIds.length > 0) {
        outcome = "conflict";
        return;
      }

      const createDerived = this.searchDerivedColumns(content);
      const upserted = await tx
        .insert(vaultNotes)
        .values({
          userId,
          noteId: proposedNoteId,
          currentRevisionId: null,
          path: normalizedPath,
          content,
          title: createDerived.title,
          tags: createDerived.tags,
          noteType: createDerived.noteType,
          wikilinks: createDerived.wikilinks,
          wordCount: createDerived.wordCount,
          searchBody: createDerived.searchBody,
          embeddingJson: createDerived.embeddingJson,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .onConflictDoUpdate({
          target: [vaultNotes.userId, vaultNotes.path],
          set: {
            content,
            title: createDerived.title,
            tags: createDerived.tags,
            noteType: createDerived.noteType,
            wikilinks: createDerived.wikilinks,
            wordCount: createDerived.wordCount,
            searchBody: createDerived.searchBody,
            embeddingJson: createDerived.embeddingJson,
            updatedAt: new Date(now),
          },
        })
        .returning();

      const row = upserted[0]!;
      if (row.currentRevisionId != null && row.currentRevisionId !== expectedRevisionId) {
        outcome = "conflict";
        return;
      }
      if (row.noteId !== proposedNoteId) {
        await acquireVaultMutationAdvisoryLocks(tx, userId, { noteIds: [row.noteId] });
      }

      const revision = revisionAfterPathUpsert({
        proposedNoteId,
        winningNoteId: row.noteId,
        winningCurrentRevisionId: row.currentRevisionId,
        path: normalizedPath,
        markdown: content,
      });

      const headUpdated = await tx
        .update(vaultNotes)
        .set({ currentRevisionId: revision.revisionId })
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
        )
        .returning();
      if (headUpdated.length > 0) {
        await this.insertRevisionInTx(tx, userId, revision);
        outcome = "written";
      }
    });

    return outcome;
  }

  async deleteWithExpectedRevision(
    userId: string,
    filePath: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    let outcome: "deleted" | "conflict" = "conflict";

    await db.transaction(async (tx) => {
      const { byPath } = await acquireVaultMutationLocks(tx, userId, {
        paths: [normalizedPath],
      });
      const existing = byPath.get(normalizedPath);
      if (!existing) {
        outcome = expectedRevisionId === null ? "deleted" : "conflict";
        return;
      }
      const head = rowToHead(existing);
      if (head.currentRevisionId !== expectedRevisionId) {
        outcome = "conflict";
        return;
      }

      const revision = createNoteRevision({
        noteId: head.noteId,
        path: normalizedPath,
        markdown: existing.content,
        operation: "delete",
        parentRevisionIds: revisionParentIds(head),
      });
      const removed = await tx
        .delete(vaultNotes)
        .where(eq(vaultNotes.id, existing.id))
        .returning();
      if (removed.length > 0) {
        await this.insertRevisionInTx(tx, userId, revision);
        outcome = "deleted";
      }
    });

    return outcome;
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);

    const db = await this.requireDb();
    let movedHead: NoteHead | null = null;

    await db.transaction(async (tx) => {
      const { byPath } = await acquireVaultMutationLocks(tx, userId, {
        paths: sortedUnique([from, to]),
      });

      if (byPath.get(to)) {
        throw new Error(`Target path already exists: ${to}`);
      }

      const existing = byPath.get(from);
      if (!existing) {
        throw new Error(`Cannot move missing note: ${from}`);
      }

      const head = rowToHead(existing);
      const noteContent = overrides?.noteContent ?? existing.content;
      const revisionMarkdown = overrides?.revisionMarkdown ?? existing.content;
      const revision = createNoteRevision({
        noteId: head.noteId,
        path: to,
        markdown: revisionMarkdown,
        operation: "move",
        parentRevisionIds: revisionParentIds(head),
        meta: { fromPath: from },
      });
      const moveDerived = this.searchDerivedColumns(noteContent, false, to);
      const updated = await tx
        .update(vaultNotes)
        .set({
          path: to,
          content: noteContent,
          currentRevisionId: revision.revisionId,
          updatedAt: new Date(),
          title: moveDerived.title,
          tags: moveDerived.tags,
          noteType: moveDerived.noteType,
          wikilinks: moveDerived.wikilinks,
          wordCount: moveDerived.wordCount,
          searchBody: moveDerived.searchBody,
          embeddingJson: moveDerived.embeddingJson,
        })
        .where(eq(vaultNotes.id, existing.id))
        .returning();
      if (updated.length === 0) {
        throw new Error(`Cannot move missing note: ${from}`);
      }
      await this.insertRevisionInTx(tx, userId, revision);

      movedHead = {
        ...head,
        path: to,
        currentRevisionId: revision.revisionId,
        updatedAt: revision.timestamp,
      };
    });

    return movedHead!;
  }

  async applySyncedRevision(_userId: string, _revision: NoteRevision): Promise<"applied" | "conflict"> {
    throw new Error("hosted_apply_synced_revision_not_supported");
  }

  async storeOrphanRevision(_userId: string, _revision: NoteRevision): Promise<void> {
    throw new Error("hosted_store_orphan_revision_not_supported");
  }

  async commitMergeRevision(_userId: string, _commit: import("./revision-cas").MergeRevisionCommit): Promise<NoteHead> {
    throw new Error("hosted_commit_merge_revision_not_supported");
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const db = await this.requireDb();
    let restoredHead: NoteHead | null = null;

    await db.transaction(async (tx) => {
      const revisionRows = await tx
        .select()
        .from(vaultNoteRevisions)
        .where(
          and(
            eq(vaultNoteRevisions.userId, userId),
            eq(vaultNoteRevisions.revisionId, revisionId),
          ),
        )
        .limit(1);

      if (!revisionRows[0]) {
        throw new Error(`Revision not found: ${revisionId}`);
      }

      const revision = rowToRevision(revisionRows[0]);
      const content = resolveRestoreContent(revision);
      const historicalPath = normalizeVaultPath(revision.path);

      const historyRows = await tx
        .select()
        .from(vaultNoteRevisions)
        .where(
          and(
            eq(vaultNoteRevisions.userId, userId),
            eq(vaultNoteRevisions.noteId, revision.noteId),
          ),
        )
        .orderBy(asc(vaultNoteRevisions.createdAt));
      const history = historyRows.map(rowToRevision);
      const historicalHead = headFromRevisionGraph(userId, revision.noteId, history);

      const livePeek = await tx
        .select()
        .from(vaultNotes)
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.noteId, revision.noteId)),
        )
        .limit(1);
      const livePeekHead = livePeek[0] ? rowToHead(livePeek[0]) : null;
      const peekParentHead = resolveParentHeadForRestore(livePeekHead, historicalHead);
      const targetPath = normalizeVaultPath(
        restoreDestinationPath(peekParentHead, revision.path),
      );

      const { byPath, byNoteId } = await acquireVaultMutationLocks(tx, userId, {
        noteIds: [revision.noteId],
        paths: sortedUnique([historicalPath, targetPath]),
      });

      const liveHead = byNoteId.get(revision.noteId)
        ? rowToHead(byNoteId.get(revision.noteId)!)
        : null;
      const normalizedPath = targetPath;
      const lockedAtHistoricalPath = byPath.get(historicalPath);
      const liveAtPath = byPath.get(normalizedPath);

      const occupantAt = (path: string) => {
        if (path === historicalPath) return lockedAtHistoricalPath?.noteId;
        if (path === normalizedPath) return liveAtPath?.noteId;
        return undefined;
      };

      for (const path of sortedUnique([historicalPath, normalizedPath])) {
        assertRestorePathAvailable(revision.noteId, path, occupantAt(path));
      }

      const now = Date.now();
      const parentHead = resolveParentHeadForRestore(
        liveHead,
        headFromRevisionGraph(
          userId,
          revision.noteId,
          history,
          liveHead?.currentRevisionId,
        ),
      );

      const restoreEntry = createNoteRevision({
        noteId: revision.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(parentHead),
        meta: { restoredFromRevisionId: revisionId },
      });

      const restoreDerived = this.searchDerivedColumns(content, false, normalizedPath);
      const headWritten = await tx
        .insert(vaultNotes)
        .values({
          userId,
          noteId: revision.noteId,
          currentRevisionId: restoreEntry.revisionId,
          path: normalizedPath,
          content,
          title: restoreDerived.title,
          tags: restoreDerived.tags,
          noteType: restoreDerived.noteType,
          wikilinks: restoreDerived.wikilinks,
          wordCount: restoreDerived.wordCount,
          searchBody: restoreDerived.searchBody,
          embeddingJson: restoreDerived.embeddingJson,
          createdAt: new Date(parentHead?.createdAt ?? now),
          updatedAt: new Date(now),
        })
        .onConflictDoUpdate({
          target: [vaultNotes.userId, vaultNotes.noteId],
          set: {
            path: normalizedPath,
            content,
            currentRevisionId: restoreEntry.revisionId,
            updatedAt: new Date(now),
            title: restoreDerived.title,
            tags: restoreDerived.tags,
            noteType: restoreDerived.noteType,
            wikilinks: restoreDerived.wikilinks,
            wordCount: restoreDerived.wordCount,
            searchBody: restoreDerived.searchBody,
            embeddingJson: restoreDerived.embeddingJson,
          },
        })
        .returning();

      if (headWritten.length === 0) {
        throw new Error(`Failed to restore note head for ${revision.noteId}`);
      }
      await this.insertRevisionInTx(tx, userId, restoreEntry);

      restoredHead = {
        userId,
        noteId: revision.noteId,
        path: normalizedPath,
        currentRevisionId: restoreEntry.revisionId,
        createdAt: parentHead?.createdAt ?? now,
        updatedAt: now,
        deleted: false,
      };
    });

    return restoredHead!;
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

  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const db = await this.requireDb();
    const rows = await db
      .select({
        path: vaultNotes.path,
        updatedAt: vaultNotes.updatedAt,
      })
      .from(vaultNotes)
      .where(eq(vaultNotes.userId, userId));

    return rows.map((row) => ({
      path: normalizeVaultPath(row.path),
      updatedAt: row.updatedAt ? row.updatedAt.getTime() : Date.now(),
    }));
  }

  async refreshSearchDerivedFields(
    userId: string,
    options: { embeddingsEnabled?: boolean } = {},
  ): Promise<number> {
    const db = await this.requireDb();
    const paths = (await this.list(userId, "", true)).filter((path) => path.endsWith(".md"));
    let updated = 0;

    for (const path of paths) {
      const content = await this.read(userId, path);
      if (isVaultNoteContentMissing(content)) continue;
      const derived = deriveStoredVaultNoteFields(content, { ...options, path });
      await db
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
        .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, path)));
      updated += 1;
    }

    return updated;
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

  async listAllRevisionsForUser(userId: string): Promise<NoteRevision[]> {
    const db = await this.requireDb();
    const rows = await db
      .select()
      .from(vaultNoteRevisions)
      .where(eq(vaultNoteRevisions.userId, userId));
    return rows.map(rowToRevision);
  }

  async patchRevisionMarkdown(
    userId: string,
    revisionId: string,
    markdown: string,
  ): Promise<"written" | "missing"> {
    const db = await this.requireDb();
    const updated = await db
      .update(vaultNoteRevisions)
      .set({ content: markdown })
      .where(
        and(
          eq(vaultNoteRevisions.userId, userId),
          eq(vaultNoteRevisions.revisionId, revisionId),
        ),
      )
      .returning({ revisionId: vaultNoteRevisions.revisionId });
    return updated.length > 0 ? "written" : "missing";
  }

  async patchNoteContentAtPath(
    userId: string,
    path: string,
    content: string,
  ): Promise<"written" | "missing"> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(path);
    const updated = await db
      .update(vaultNotes)
      .set({ content })
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)))
      .returning({ id: vaultNotes.id });
    return updated.length > 0 ? "written" : "missing";
  }

  async compareAndSetNoteContent(
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(path);
    const derived = this.searchDerivedColumns(nextContent, false, normalizedPath);

    const updated = await db
      .update(vaultNotes)
      .set({
        content: nextContent,
        title: derived.title,
        tags: derived.tags,
        noteType: derived.noteType,
        wikilinks: derived.wikilinks,
        wordCount: derived.wordCount,
        searchBody: derived.searchBody,
        embeddingJson: derived.embeddingJson,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(vaultNotes.userId, userId),
          eq(vaultNotes.path, normalizedPath),
          eq(vaultNotes.content, expectedContent),
        ),
      )
      .returning({ id: vaultNotes.id });

    if (updated.length > 0) {
      return "written";
    }

    const row = await db
      .select({
        content: vaultNotes.content,
        path: vaultNotes.path,
      })
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)))
      .limit(1);
    if (row.length === 0) {
      return "missing";
    }
    return "conflict";
  }

  async compareAndSetRevisionMarkdown(
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    const db = await this.requireDb();
    const updated = await db
      .update(vaultNoteRevisions)
      .set({ content: nextMarkdown })
      .where(
        and(
          eq(vaultNoteRevisions.userId, userId),
          eq(vaultNoteRevisions.revisionId, revisionId),
          eq(vaultNoteRevisions.content, expectedMarkdown),
        ),
      )
      .returning({ revisionId: vaultNoteRevisions.revisionId });

    if (updated.length > 0) {
      return "written";
    }
    const row = await db
      .select({ content: vaultNoteRevisions.content })
      .from(vaultNoteRevisions)
      .where(
        and(
          eq(vaultNoteRevisions.userId, userId),
          eq(vaultNoteRevisions.revisionId, revisionId),
        ),
      )
      .limit(1);
    if (row.length === 0) {
      return "missing";
    }
    return "conflict";
  }

  /**
   * Single DB transaction: CAS note head + revision markdown together.
   * Never silently succeeds when either conditional update matches 0 rows.
   */
  async compareAndSetNoteAndRevision(
    userId: string,
    path: string,
    revisionId: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<
    | { status: "written" }
    | { status: "conflict"; note?: "conflict" | "missing" | "deleted"; revision?: "conflict" | "missing" }
    | { status: "missing" }
    | { status: "deleted" }
  > {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(path);
    const derived = this.searchDerivedColumns(nextContent, false, normalizedPath);

    return db.transaction(async (tx) => {
      const revUpdated = await tx
        .update(vaultNoteRevisions)
        .set({ content: nextContent })
        .where(
          and(
            eq(vaultNoteRevisions.userId, userId),
            eq(vaultNoteRevisions.revisionId, revisionId),
            eq(vaultNoteRevisions.content, expectedContent),
          ),
        )
        .returning({ revisionId: vaultNoteRevisions.revisionId });

      if (revUpdated.length === 0) {
        const revRow = await tx
          .select({ content: vaultNoteRevisions.content })
          .from(vaultNoteRevisions)
          .where(
            and(
              eq(vaultNoteRevisions.userId, userId),
              eq(vaultNoteRevisions.revisionId, revisionId),
            ),
          )
          .limit(1);
        if (revRow.length === 0) {
          return { status: "missing" as const };
        }
        return { status: "conflict" as const, revision: "conflict" as const };
      }

      const noteUpdated = await tx
        .update(vaultNotes)
        .set({
          content: nextContent,
          title: derived.title,
          tags: derived.tags,
          noteType: derived.noteType,
          wikilinks: derived.wikilinks,
          wordCount: derived.wordCount,
          searchBody: derived.searchBody,
          embeddingJson: derived.embeddingJson,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(vaultNotes.userId, userId),
            eq(vaultNotes.path, normalizedPath),
            eq(vaultNotes.content, expectedContent),
          ),
        )
        .returning({ id: vaultNotes.id });

      if (noteUpdated.length === 0) {
        const noteRow = await tx
          .select({ content: vaultNotes.content })
          .from(vaultNotes)
          .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)))
          .limit(1);
        if (noteRow.length === 0) {
          // Returning here would commit the revision update — abort instead.
          throw new DualCasNoteMissingError();
        }
        // Roll back revision write by aborting the transaction.
        throw new DualCasNoteConflictError();
      }

      return { status: "written" as const };
    }).catch((error) => {
      if (error instanceof DualCasNoteConflictError) {
        return { status: "conflict" as const, note: "conflict" as const };
      }
      if (error instanceof DualCasNoteMissingError) {
        return { status: "missing" as const };
      }
      throw error;
    });
  }

  async countUnsealedHostedNotesForUser(userId: string): Promise<{
    unsealedNotes: number;
    plaintextRevisions: number;
  }> {
    const db = await this.requireDb();
    const noteRows = await db
      .select({
        content: vaultNotes.content,
        title: vaultNotes.title,
        tags: vaultNotes.tags,
        searchBody: vaultNotes.searchBody,
        embeddingJson: vaultNotes.embeddingJson,
      })
      .from(vaultNotes)
      .where(eq(vaultNotes.userId, userId));

    let unsealedNotes = 0;
    for (const row of noteRows) {
      if (!isHostedNoteRowSealed(row)) {
        unsealedNotes += 1;
      }
    }

    const revisionRows = await db
      .select({ content: vaultNoteRevisions.content })
      .from(vaultNoteRevisions)
      .where(eq(vaultNoteRevisions.userId, userId));

    let plaintextRevisions = 0;
    for (const row of revisionRows) {
      if (!isEncryptedNoteEnvelope(row.content)) {
        plaintextRevisions += 1;
      }
    }

    return { unsealedNotes, plaintextRevisions };
  }

  async purgePlaintextRevisionsForUser(userId: string): Promise<number> {
    const db = await this.requireDb();
    const unsealed = await this.countUnsealedHostedNotesForUser(userId);
    if (unsealed.unsealedNotes > 0) {
      throw new HostedPlaintextPurgeBlockedError({
        unsealedNoteCount: unsealed.unsealedNotes,
        unsealedRevisionCount: unsealed.plaintextRevisions,
      });
    }

    const headRows = await db
      .select({ revisionId: vaultNotes.currentRevisionId })
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), isNotNull(vaultNotes.currentRevisionId)));
    const protectedHeadRevisionIds = headRows
      .map((row) => row.revisionId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);

    const deleteConditions = [
      eq(vaultNoteRevisions.userId, userId),
      not(sql`${vaultNoteRevisions.content} like ${`${VAULT_NOTE_ENVELOPE_PREFIX}%`}`),
    ];
    if (protectedHeadRevisionIds.length > 0) {
      deleteConditions.push(notInArray(vaultNoteRevisions.revisionId, protectedHeadRevisionIds));
    }

    const deleted = await db
      .delete(vaultNoteRevisions)
      .where(and(...deleteConditions))
      .returning({ revisionId: vaultNoteRevisions.revisionId });

    return deleted.length;
  }
}