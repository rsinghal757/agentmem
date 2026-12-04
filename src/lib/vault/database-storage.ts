import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  RevisionOperation,
} from "@/types/vault";
import { getDb } from "@/db";
import { vaultNoteRevisions, vaultNotes } from "@/db/schema";
import { and, asc, eq } from "drizzle-orm";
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
} from "./note-revision-engine";
import {
  acquireVaultNoteAdvisoryLock,
  acquireVaultPathAdvisoryLock,
} from "./vault-postgres-locks";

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

/** PostgreSQL-backed vault storage with stable note ids and revision history. */
export class DatabaseVaultStorage implements RevisionCapableVaultStorage {
  constructor(private readonly resolveDb: DbResolver = getDb) {}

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

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();

    await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(vaultNotes)
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
        )
        .limit(1)
        .for("update");

      if (existing[0]) {
        await acquireVaultNoteAdvisoryLock(tx, userId, existing[0].noteId);
        const head = rowToHead(existing[0]);
        const revision = createNoteRevision({
          noteId: head.noteId,
          path: normalizedPath,
          markdown: content,
          operation: "update",
          parentRevisionIds: revisionParentIds(head),
        });
        const updated = await tx
          .update(vaultNotes)
          .set({
            content,
            currentRevisionId: revision.revisionId,
            updatedAt: new Date(),
          })
          .where(eq(vaultNotes.id, existing[0].id))
          .returning();
        if (updated.length > 0) {
          await this.insertRevisionInTx(tx, userId, revision);
          return;
        }
      }

      await acquireVaultPathAdvisoryLock(tx, userId, normalizedPath);
      const proposedNoteId = newNoteId();
      const upserted = await tx
        .insert(vaultNotes)
        .values({
          userId,
          noteId: proposedNoteId,
          currentRevisionId: null,
          path: normalizedPath,
          content,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .onConflictDoUpdate({
          target: [vaultNotes.userId, vaultNotes.path],
          set: {
            content,
            updatedAt: new Date(now),
          },
        })
        .returning();

      const row = upserted[0]!;
      await acquireVaultNoteAdvisoryLock(tx, userId, row.noteId);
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
      const existing = await tx
        .select()
        .from(vaultNotes)
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
        )
        .limit(1)
        .for("update");
      if (!existing[0]) return;

      await acquireVaultNoteAdvisoryLock(tx, userId, existing[0].noteId);
      const head = rowToHead(existing[0]);
      const revision = createNoteRevision({
        noteId: head.noteId,
        path: normalizedPath,
        markdown: existing[0].content,
        operation: "delete",
        parentRevisionIds: revisionParentIds(head),
      });
      const removed = await tx
        .delete(vaultNotes)
        .where(eq(vaultNotes.id, existing[0].id))
        .returning();
      if (removed.length > 0) {
        await this.insertRevisionInTx(tx, userId, revision);
      }
    });
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);

    const db = await this.requireDb();
    let movedHead: NoteHead | null = null;

    await db.transaction(async (tx) => {
      await acquireVaultPathAdvisoryLock(tx, userId, to);

      const target = await tx
        .select()
        .from(vaultNotes)
        .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, to)))
        .limit(1)
        .for("update");
      if (target[0]) {
        throw new Error(`Target path already exists: ${to}`);
      }

      const existing = await tx
        .select()
        .from(vaultNotes)
        .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, from)))
        .limit(1)
        .for("update");
      if (!existing[0]) {
        throw new Error(`Cannot move missing note: ${from}`);
      }

      await acquireVaultNoteAdvisoryLock(tx, userId, existing[0].noteId);
      const head = rowToHead(existing[0]);
      const revision = createNoteRevision({
        noteId: head.noteId,
        path: to,
        markdown: existing[0].content,
        operation: "move",
        parentRevisionIds: revisionParentIds(head),
        meta: { fromPath: from },
      });
      const updated = await tx
        .update(vaultNotes)
        .set({
          path: to,
          currentRevisionId: revision.revisionId,
          updatedAt: new Date(),
        })
        .where(eq(vaultNotes.id, existing[0].id))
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

      await acquireVaultNoteAdvisoryLock(tx, userId, revision.noteId);
      await acquireVaultPathAdvisoryLock(tx, userId, historicalPath);

      const lockedByNoteId = await tx
        .select()
        .from(vaultNotes)
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.noteId, revision.noteId)),
        )
        .limit(1)
        .for("update");

      const lockedAtHistoricalPath = await tx
        .select()
        .from(vaultNotes)
        .where(
          and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, historicalPath)),
        )
        .limit(1)
        .for("update");

      const liveHead = lockedByNoteId[0] ? rowToHead(lockedByNoteId[0]) : null;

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
      const historicalHead = headFromRevisionGraph(
        userId,
        revision.noteId,
        history,
        liveHead?.currentRevisionId,
      );
      const parentHead = resolveParentHeadForRestore(liveHead, historicalHead);
      const targetPath =
        parentHead && !parentHead.deleted ? parentHead.path : revision.path;
      const normalizedPath = normalizeVaultPath(targetPath);

      if (normalizedPath !== historicalPath) {
        await acquireVaultPathAdvisoryLock(tx, userId, normalizedPath);
      }

      const liveAtPath =
        normalizedPath === historicalPath
          ? lockedAtHistoricalPath
          : await tx
              .select()
              .from(vaultNotes)
              .where(
                and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
              )
              .limit(1)
              .for("update");

      const occupantAt = (path: string) => {
        if (path === historicalPath) return lockedAtHistoricalPath[0]?.noteId;
        if (path === normalizedPath) return liveAtPath[0]?.noteId;
        return undefined;
      };

      for (const path of new Set([historicalPath, normalizedPath])) {
        assertRestorePathAvailable(revision.noteId, path, occupantAt(path));
      }

      const now = Date.now();
      const restoreEntry = createNoteRevision({
        noteId: revision.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(parentHead),
        meta: { restoredFromRevisionId: revisionId },
      });

      const headWritten = await tx
        .insert(vaultNotes)
        .values({
          userId,
          noteId: revision.noteId,
          currentRevisionId: restoreEntry.revisionId,
          path: normalizedPath,
          content,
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