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
  buildHeadForCreate,
  createNoteRevision,
  resolveRestoreContent,
  revisionParentIds,
  findHeadRevision,
  sortRevisionsChronologically,
} from "./note-revision-engine";

type DbResolver = typeof getDb;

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
    if (revisions.length === 0) return null;
    const sorted = sortRevisionsChronologically(revisions);
    const latest = findHeadRevision(revisions) ?? sorted.at(-1)!;
    return {
      userId,
      noteId,
      path: latest.path,
      currentRevisionId: latest.revisionId,
      createdAt: sorted[0]!.timestamp,
      updatedAt: latest.timestamp,
      deleted: latest.operation === "delete",
    };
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

  private async insertRevision(
    userId: string,
    revision: NoteRevision,
  ): Promise<void> {
    const db = await this.requireDb();
    await db.insert(vaultNoteRevisions).values({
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

    const existing = await db
      .select()
      .from(vaultNotes)
      .where(
        and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
      )
      .limit(1);

    if (existing[0]) {
      const head = rowToHead(existing[0]);
      const revision = createNoteRevision({
        noteId: head.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(head),
      });
      await this.insertRevision(userId, revision);
      await db
        .update(vaultNotes)
        .set({
          content,
          currentRevisionId: revision.revisionId,
          updatedAt: new Date(),
        })
        .where(eq(vaultNotes.id, existing[0].id));
      return;
    }

    const seedRevision = createNoteRevision({
      noteId: "pending",
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
    });
    const head = buildHeadForCreate(userId, normalizedPath, seedRevision.revisionId, now);
    const revision = createNoteRevision({
      noteId: head.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
      revisionId: seedRevision.revisionId,
    });
    await this.insertRevision(userId, revision);

    await db.insert(vaultNotes).values({
      userId,
      noteId: head.noteId,
      currentRevisionId: revision.revisionId,
      path: normalizedPath,
      content,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const db = await this.requireDb();
    const normalizedPath = normalizeVaultPath(filePath);
    const existing = await db
      .select()
      .from(vaultNotes)
      .where(
        and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, normalizedPath)),
      )
      .limit(1);
    if (!existing[0]) return;

    const head = rowToHead(existing[0]);
    const revision = createNoteRevision({
      noteId: head.noteId,
      path: normalizedPath,
      markdown: existing[0].content,
      operation: "delete",
      parentRevisionIds: revisionParentIds(head),
    });
    await this.insertRevision(userId, revision);
    await db
      .delete(vaultNotes)
      .where(eq(vaultNotes.id, existing[0].id));
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);
    if (await this.exists(userId, to)) {
      throw new Error(`Target path already exists: ${to}`);
    }

    const db = await this.requireDb();
    const existing = await db
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, from)))
      .limit(1);
    if (!existing[0]) {
      throw new Error(`Cannot move missing note: ${from}`);
    }

    const head = rowToHead(existing[0]);
    const revision = createNoteRevision({
      noteId: head.noteId,
      path: to,
      markdown: existing[0].content,
      operation: "move",
      parentRevisionIds: revisionParentIds(head),
      meta: { fromPath: from },
    });
    await this.insertRevision(userId, revision);
    await db
      .update(vaultNotes)
      .set({
        path: to,
        currentRevisionId: revision.revisionId,
        updatedAt: new Date(),
      })
      .where(eq(vaultNotes.id, existing[0].id));

    return {
      ...head,
      path: to,
      currentRevisionId: revision.revisionId,
      updatedAt: revision.timestamp,
    };
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const revision = await this.getRevision(userId, revisionId);
    if (!revision) {
      throw new Error(`Revision not found: ${revisionId}`);
    }
    const content = resolveRestoreContent(revision);
    const headById = await this.getNoteHeadById(userId, revision.noteId);
    const targetPath = headById && !headById.deleted ? headById.path : revision.path;
    const normalizedPath = normalizeVaultPath(targetPath);
    const now = Date.now();

    const restoreEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "update",
      parentRevisionIds: revisionParentIds(
        headById && !headById.deleted ? headById : null,
      ),
      meta: { restoredFromRevisionId: revisionId },
    });
    await this.insertRevision(userId, restoreEntry);

    const db = await this.requireDb();
    await db
      .insert(vaultNotes)
      .values({
        userId,
        noteId: revision.noteId,
        currentRevisionId: restoreEntry.revisionId,
        path: normalizedPath,
        content,
        createdAt: new Date(headById?.createdAt ?? now),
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
      });

    return {
      userId,
      noteId: revision.noteId,
      path: normalizedPath,
      currentRevisionId: restoreEntry.revisionId,
      createdAt: headById?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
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