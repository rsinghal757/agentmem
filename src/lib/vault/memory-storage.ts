import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
} from "@/types/vault";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";
import {
  assertRestorePathAvailable,
  buildHeadForCreate,
  createNoteRevision,
  findHeadRevision,
  resolveRestoreContent,
  revisionParentIds,
  sortRevisionsChronologically,
} from "./note-revision-engine";

type StoredNote = {
  userId: string;
  noteId: string;
  path: string;
  content: string;
  currentRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
};

function headFromStored(note: StoredNote): NoteHead {
  return {
    userId: note.userId,
    noteId: note.noteId,
    path: note.path,
    currentRevisionId: note.currentRevisionId,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    deleted: note.deleted,
  };
}

function noteIdentityKey(userId: string, noteId: string): string {
  return `${userId}\0${noteId}`;
}

/** In-memory vault storage with stable note ids and revision history. */
export class InMemoryVaultStorage implements RevisionCapableVaultStorage {
  private readonly notesByPath = new Map<string, StoredNote>();
  private readonly notesById = new Map<string, StoredNote>();
  private readonly revisionsByNote = new Map<string, NoteRevision[]>();

  clear(): void {
    this.notesByPath.clear();
    this.notesById.clear();
    this.revisionsByNote.clear();
  }

  private getStoredAtPath(userId: string, filePath: string): StoredNote | undefined {
    return this.notesByPath.get(vaultStorageKey(userId, filePath));
  }

  private putStored(note: StoredNote): void {
    this.notesByPath.set(vaultStorageKey(note.userId, note.path), note);
    this.notesById.set(noteIdentityKey(note.userId, note.noteId), note);
  }

  private appendRevision(userId: string, revision: NoteRevision): void {
    const key = noteIdentityKey(userId, revision.noteId);
    const list = this.revisionsByNote.get(key) ?? [];
    list.push(revision);
    this.revisionsByNote.set(key, list);
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    const note = this.getStoredAtPath(userId, normalizeVaultPath(path));
    return note ? headFromStored(note) : null;
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    const note = this.notesById.get(noteIdentityKey(userId, noteId));
    if (note) {
      return headFromStored(note);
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
    const heads: NoteHead[] = [];
    for (const note of this.notesByPath.values()) {
      if (note.userId === userId && !note.deleted) {
        heads.push(headFromStored(note));
      }
    }
    return heads;
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    return [...(this.revisionsByNote.get(noteIdentityKey(userId, noteId)) ?? [])];
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    const prefix = `${userId}\0`;
    for (const [key, revisions] of this.revisionsByNote.entries()) {
      if (!key.startsWith(prefix)) continue;
      const hit = revisions.find((r) => r.revisionId === revisionId);
      if (hit) return hit;
    }
    return null;
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const note = this.getStoredAtPath(userId, filePath);
    if (!note || note.deleted) return null;
    return note.content;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();
    const existing = this.getStoredAtPath(userId, normalizedPath);

    if (existing && !existing.deleted) {
      const revision = createNoteRevision({
        noteId: existing.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(headFromStored(existing)),
      });
      this.appendRevision(userId, revision);
      existing.content = content;
      existing.currentRevisionId = revision.revisionId;
      existing.updatedAt = now;
      this.putStored(existing);
      return;
    }

    const revisionId = createNoteRevision({
      noteId: "pending",
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
    }).revisionId;

    const head = buildHeadForCreate(userId, normalizedPath, revisionId, now);
    const createRevision = createNoteRevision({
      noteId: head.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
      revisionId,
    });

    const note: StoredNote = {
      userId,
      noteId: head.noteId,
      path: normalizedPath,
      content,
      currentRevisionId: revisionId,
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };

    this.appendRevision(userId, createRevision);
    this.putStored(note);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const existing = this.getStoredAtPath(userId, normalizedPath);
    if (!existing || existing.deleted) return;

    const now = Date.now();
    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: normalizedPath,
      markdown: existing.content,
      operation: "delete",
      parentRevisionIds: revisionParentIds(headFromStored(existing)),
    });
    this.appendRevision(userId, revision);

    existing.deleted = true;
    existing.currentRevisionId = revision.revisionId;
    existing.updatedAt = now;
    this.notesByPath.delete(vaultStorageKey(userId, normalizedPath));
    this.notesById.delete(noteIdentityKey(userId, existing.noteId));
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);
    const existing = this.getStoredAtPath(userId, from);
    if (!existing || existing.deleted) {
      throw new Error(`Cannot move missing note: ${from}`);
    }
    if (await this.exists(userId, to)) {
      throw new Error(`Target path already exists: ${to}`);
    }

    const now = Date.now();
    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: existing.content,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromStored(existing)),
      meta: { fromPath: from },
    });
    this.appendRevision(userId, revision);

    this.notesByPath.delete(vaultStorageKey(userId, from));
    existing.path = to;
    existing.currentRevisionId = revision.revisionId;
    existing.updatedAt = now;
    this.putStored(existing);
    return headFromStored(existing);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const revision = await this.getRevision(userId, revisionId);
    if (!revision) {
      throw new Error(`Revision not found: ${revisionId}`);
    }
    const content = resolveRestoreContent(revision);
    const note = this.notesById.get(noteIdentityKey(userId, revision.noteId));
    const headById = note ? headFromStored(note) : await this.getNoteHeadById(userId, revision.noteId);
    const targetPath =
      headById && !headById.deleted ? headById.path : revision.path;

    const normalizedPath = normalizeVaultPath(targetPath);
    const occupant = this.getStoredAtPath(userId, normalizedPath);
    assertRestorePathAvailable(
      revision.noteId,
      normalizedPath,
      occupant?.deleted ? undefined : occupant?.noteId,
    );

    const now = Date.now();
    const parentHead = headById && !headById.deleted ? headById : null;

    const restoreRevisionEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "update",
      parentRevisionIds: revisionParentIds(parentHead),
      meta: { restoredFromRevisionId: revisionId },
    });
    this.appendRevision(userId, restoreRevisionEntry);

    if (note && !note.deleted) {
      note.content = content;
      note.path = normalizedPath;
      note.currentRevisionId = restoreRevisionEntry.revisionId;
      note.updatedAt = now;
      this.putStored(note);
      return headFromStored(note);
    }

    const head = buildHeadForCreate(
      userId,
      normalizedPath,
      restoreRevisionEntry.revisionId,
      now,
      revision.noteId,
    );
    const stored: StoredNote = {
      userId,
      noteId: revision.noteId,
      path: normalizedPath,
      content,
      currentRevisionId: restoreRevisionEntry.revisionId,
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
    this.putStored(stored);
    return head;
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    const paths: string[] = [];
    for (const note of this.notesByPath.values()) {
      if (note.userId === userId && !note.deleted) {
        paths.push(note.path);
      }
    }
    return filterVaultListedPaths(paths, directory, recursive).sort();
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    const note = this.getStoredAtPath(userId, filePath);
    return note !== undefined && !note.deleted;
  }
}