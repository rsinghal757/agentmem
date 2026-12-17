import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
} from "@/types/vault";
import { MemoryVaultSearchIndex } from "@/lib/vault/retrieval/memory-search-index";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { normalizeVaultPath } from "./paths";
import { VaultSyncPathCollisionError } from "./errors";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";
import {
  assertRestorePathsAvailable,
  buildHeadForCreate,
  createNoteRevision,
  headFromRevisionGraph,
  resolveParentHeadForRestore,
  restoreDestinationPath,
  resolveRestoreContent,
  revisionParentIds,
} from "./note-revision-engine";
import { liveParentsMatchRevision, type SyncApplyResult } from "./sync-apply-cas";
import type {
  EncryptedMoveCommit,
  EncryptedRestoreCommit,
  MergeRevisionCommit,
  MoveNoteCasResult,
  RestoreSnapshotCasResult,
} from "./revision-cas";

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
  private readonly searchIndex = new MemoryVaultSearchIndex();
  /** Serialize CAS mutations so concurrent expectedRevision writers cannot both win. */
  private mutationChain: Promise<void> = Promise.resolve();

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  clear(): void {
    this.notesByPath.clear();
    this.notesById.clear();
    this.revisionsByNote.clear();
    this.searchIndex.clear();
    this.mutationChain = Promise.resolve();
  }

  private async withMutationLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.mutationChain.then(() => fn());
    this.mutationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private getStoredAtPath(userId: string, filePath: string): StoredNote | undefined {
    return this.notesByPath.get(vaultStorageKey(userId, filePath));
  }

  private putStored(note: StoredNote): void {
    this.notesByPath.set(vaultStorageKey(note.userId, note.path), note);
    this.notesById.set(noteIdentityKey(note.userId, note.noteId), note);
  }

  /** Free the unique note-id slot when a tombstone lives at a different path than the restore/apply target. */
  private releaseRetainedHeadAwayFromPath(
    userId: string,
    noteId: string,
    targetPath: string,
  ): string | null {
    const retained = this.notesById.get(noteIdentityKey(userId, noteId));
    if (!retained) return null;
    const retainedPath = normalizeVaultPath(retained.path);
    const normalizedTarget = normalizeVaultPath(targetPath);
    if (retainedPath === normalizedTarget) return null;
    const occupant = this.getStoredAtPath(userId, retainedPath);
    if (occupant && occupant.noteId !== noteId) {
      return null;
    }
    if (occupant) {
      this.notesByPath.delete(vaultStorageKey(userId, retainedPath));
    }
    return occupant ? retainedPath : null;
  }

  private appendRevision(userId: string, revision: NoteRevision): void {
    const key = noteIdentityKey(userId, revision.noteId);
    const list = this.revisionsByNote.get(key) ?? [];
    list.push(revision);
    this.revisionsByNote.set(key, list);
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    const note = this.getStoredAtPath(userId, normalizeVaultPath(path));
    if (!note || note.deleted) return null;
    return headFromStored(note);
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    const note = this.notesById.get(noteIdentityKey(userId, noteId));
    return note ? headFromStored(note) : null;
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

  async listAllRevisionsForUser(userId: string): Promise<NoteRevision[]> {
    const prefix = `${userId}\0`;
    const all: NoteRevision[] = [];
    for (const [key, revisions] of this.revisionsByNote.entries()) {
      if (key.startsWith(prefix)) {
        all.push(...revisions);
      }
    }
    return all;
  }

  private resolveLiveHeadForApply(userId: string, noteId: string): NoteHead | null {
    const note = this.notesById.get(noteIdentityKey(userId, noteId));
    return note ? headFromStored(note) : null;
  }

  async storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void> {
    this.appendRevision(userId, revision);
  }

  private assertSyncDestinationPathAllowed(
    occupant: StoredNote | null | undefined,
    revision: NoteRevision,
    path: string,
  ): void {
    if (!occupant || occupant.deleted) return;
    if (occupant.noteId !== revision.noteId) {
      throw new VaultSyncPathCollisionError(path, revision.noteId, occupant.noteId);
    }
  }

  async applySyncedRevision(userId: string, revision: NoteRevision): Promise<SyncApplyResult> {
    const normalizedPath = normalizeVaultPath(revision.path);
    const timestamp = revision.timestamp ?? Date.now();
    const archiveOnParentConflict = (): SyncApplyResult => {
      this.appendRevision(userId, revision);
      return "conflict";
    };

    if (revision.operation === "delete") {
      const existing = this.getStoredAtPath(userId, normalizedPath);
      this.assertSyncDestinationPathAllowed(existing, revision, normalizedPath);
      const liveHead = this.resolveLiveHeadForApply(userId, revision.noteId);
      if (!liveParentsMatchRevision(liveHead, revision)) {
        return archiveOnParentConflict();
      }
      this.appendRevision(userId, revision);
      if (existing) {
        existing.deleted = true;
        existing.currentRevisionId = revision.revisionId;
        existing.updatedAt = timestamp;
        this.putStored(existing);
      } else {
        this.putStored({
          userId,
          noteId: revision.noteId,
          path: normalizedPath,
          content: revision.markdown,
          currentRevisionId: revision.revisionId,
          createdAt: timestamp,
          updatedAt: timestamp,
          deleted: true,
        });
      }
      await this.searchIndex.remove(userId, normalizedPath);
      return "applied";
    }
  if (revision.operation === "move") {
    const fromPathRaw = revision.meta?.fromPath;
    if (typeof fromPathRaw === "string" && fromPathRaw.length > 0) {
      const fromPath = normalizeVaultPath(fromPathRaw);
      const source = this.getStoredAtPath(userId, fromPath);
      if (source && source.noteId === revision.noteId) {
        this.notesByPath.delete(vaultStorageKey(userId, fromPath));
        await this.searchIndex.remove(userId, fromPath);
      }
    }
    const destOccupant = this.getStoredAtPath(userId, normalizedPath);
    this.assertSyncDestinationPathAllowed(destOccupant, revision, normalizedPath);
    const liveHead = this.resolveLiveHeadForApply(userId, revision.noteId);
    if (!liveParentsMatchRevision(liveHead, revision)) {
      return archiveOnParentConflict();
    }
    this.appendRevision(userId, revision);
    const releasedPath = this.releaseRetainedHeadAwayFromPath(
      userId,
      revision.noteId,
      normalizedPath,
    );
    const note: StoredNote = {
      userId,
      noteId: revision.noteId,
      path: normalizedPath,
      content: revision.markdown,
      currentRevisionId: revision.revisionId,
      createdAt: timestamp,
      updatedAt: timestamp,
      deleted: false,
    };
    this.putStored(note);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, revision.markdown, {
      embeddingsEnabled: false,
      updatedAt: timestamp,
    });
    return "applied";
  }
    const existing = this.getStoredAtPath(userId, normalizedPath);
    this.assertSyncDestinationPathAllowed(existing, revision, normalizedPath);
    const liveHead = this.resolveLiveHeadForApply(userId, revision.noteId);
    if (!liveParentsMatchRevision(liveHead, revision)) {
      return archiveOnParentConflict();
    }
    this.appendRevision(userId, revision);
    if (!existing || existing.deleted) {
      const releasedPath = this.releaseRetainedHeadAwayFromPath(
        userId,
        revision.noteId,
        normalizedPath,
      );
      const note: StoredNote = {
        userId,
        noteId: revision.noteId,
        path: normalizedPath,
        content: revision.markdown,
        currentRevisionId: revision.revisionId,
        createdAt: timestamp,
        updatedAt: timestamp,
        deleted: false,
      };
      this.putStored(note);
      if (releasedPath) {
        await this.searchIndex.remove(userId, releasedPath);
      }
      await upsertSearchDocument(this.searchIndex, userId, normalizedPath, revision.markdown, {
        embeddingsEnabled: false,
        updatedAt: timestamp,
      });
      return "applied";
    }
    const releasedPath = this.releaseRetainedHeadAwayFromPath(
      userId,
      revision.noteId,
      normalizedPath,
    );
    existing.noteId = revision.noteId;
    existing.content = revision.markdown;
    existing.currentRevisionId = revision.revisionId;
    existing.updatedAt = timestamp;
    existing.deleted = false;
    this.putStored(existing);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, revision.markdown, {
      embeddingsEnabled: false,
      updatedAt: timestamp,
    });
    return "applied";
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

  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    const note = this.getStoredAtPath(userId, path);
    if (!note || note.deleted) return null;
    return {
      content: note.content,
      noteId: note.noteId,
      currentRevisionId: note.currentRevisionId,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      path: note.path,
    };
  }

  private async writeUnlocked(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<void> {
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
      await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
        embeddingsEnabled: false,
        updatedAt: now,
      });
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
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    return this.withMutationLock(() => this.writeUnlocked(userId, filePath, content));
  }

  private async deleteUnlocked(userId: string, filePath: string): Promise<void> {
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
    this.putStored(existing);
    await this.searchIndex.remove(userId, normalizedPath);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    return this.withMutationLock(() => this.deleteUnlocked(userId, filePath));
  }

  async writeCreateOnly(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    return this.withMutationLock(async () => {
      const normalizedPath = normalizeVaultPath(filePath);
      const existing = this.getStoredAtPath(userId, normalizedPath);
      if (existing && !existing.deleted) {
        return "already_exists";
      }
      await this.writeUnlocked(userId, normalizedPath, content);
      return "created";
    });
  }

  async writeWithExpectedRevision(
    userId: string,
    filePath: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    return this.withMutationLock(async () => {
      const normalizedPath = normalizeVaultPath(filePath);
      const existing = this.getStoredAtPath(userId, normalizedPath);
      const live =
        existing && !existing.deleted
          ? existing.currentRevisionId
          : null;
      if (live !== expectedRevisionId) {
        return "conflict";
      }
      await this.writeUnlocked(userId, normalizedPath, content);
      return "written";
    });
  }

  async deleteWithExpectedRevision(
    userId: string,
    filePath: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    return this.withMutationLock(async () => {
      const normalizedPath = normalizeVaultPath(filePath);
      const existing = this.getStoredAtPath(userId, normalizedPath);
      const live =
        existing && !existing.deleted
          ? existing.currentRevisionId
          : null;
      if (live !== expectedRevisionId) {
        return "conflict";
      }
      await this.deleteUnlocked(userId, normalizedPath);
      return "deleted";
    });
  }

  /**
   * Adoption rollback helper: when the live note is still exactly what a
   * create-only import wrote, remove head + all revision history (no tombstone).
   */
  async expungeUnchangedNote(
    userId: string,
    filePath: string,
    expected: {
      noteId: string;
      revisionId: string;
      rawContent: string;
    },
  ): Promise<"expunged" | "conflict"> {
    return this.withMutationLock(async () => {
      const normalizedPath = normalizeVaultPath(filePath);
      const existing = this.getStoredAtPath(userId, normalizedPath);
      if (
        !existing ||
        existing.deleted ||
        existing.noteId !== expected.noteId ||
        existing.currentRevisionId !== expected.revisionId ||
        existing.content !== expected.rawContent
      ) {
        if (!existing) {
          const idKey = noteIdentityKey(userId, expected.noteId);
          const leftover = this.revisionsByNote.get(idKey) ?? [];
          if (leftover.length === 0 && !this.notesById.has(idKey)) {
            return "expunged";
          }
        }
        return "conflict";
      }

      const idKey = noteIdentityKey(userId, expected.noteId);
      const history = this.revisionsByNote.get(idKey) ?? [];
      // Sync can archive a remote branch with storeOrphanRevision without
      // advancing the live head. Refuse to delete that other writer's history.
      if (
        history.length !== 1 ||
        history[0].revisionId !== expected.revisionId ||
        history[0].noteId !== expected.noteId ||
        history[0].markdown !== expected.rawContent
      ) {
        return "conflict";
      }

      this.notesByPath.delete(vaultStorageKey(userId, normalizedPath));
      this.notesById.delete(idKey);
      this.revisionsByNote.delete(idKey);
      await this.searchIndex.remove(userId, normalizedPath);
      return "expunged";
    });
  }

  async moveNoteCas(
    userId: string,
    fromPath: string,
    toPath: string,
    commit: EncryptedMoveCommit,
  ): Promise<MoveNoteCasResult> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);
    const existing = this.getStoredAtPath(userId, from);
    if (!existing || existing.deleted) {
      return { ok: false, reason: "missing_source" };
    }
    if (existing.content !== commit.expectedSourceContent) {
      return { ok: false, reason: "source_conflict" };
    }
    if (await this.exists(userId, to)) {
      return { ok: false, reason: "target_exists" };
    }

    const now = Date.now();
    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: commit.revisionMarkdown,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromStored(existing)),
      meta: { fromPath: from },
    });
    this.appendRevision(userId, revision);

    this.notesByPath.delete(vaultStorageKey(userId, from));
    existing.path = to;
    existing.content = commit.noteContent;
    existing.currentRevisionId = revision.revisionId;
    existing.updatedAt = now;
    this.putStored(existing);
    await this.searchIndex.remove(userId, from);
    await upsertSearchDocument(this.searchIndex, userId, to, existing.content, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
    return { ok: true, head: headFromStored(existing) };
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
    overrides?: { noteContent: string; revisionMarkdown: string },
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
    const noteContent = overrides?.noteContent ?? existing.content;
    const revisionMarkdown = overrides?.revisionMarkdown ?? existing.content;
    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: revisionMarkdown,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromStored(existing)),
      meta: { fromPath: from },
    });
    this.appendRevision(userId, revision);

    this.notesByPath.delete(vaultStorageKey(userId, from));
    existing.path = to;
    existing.content = noteContent;
    existing.currentRevisionId = revision.revisionId;
    existing.updatedAt = now;
    this.putStored(existing);
    await this.searchIndex.remove(userId, from);
    await upsertSearchDocument(this.searchIndex, userId, to, existing.content, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
    return headFromStored(existing);
  }

  private async computeRestoreTargetPath(userId: string, revision: NoteRevision): Promise<string> {
    const note = this.notesById.get(noteIdentityKey(userId, revision.noteId));
    const allRevisions = await this.listRevisions(userId, revision.noteId);
    const appliedHead = note ? headFromStored(note) : null;
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, allRevisions);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    return restoreDestinationPath(parentHead, revision.path);
  }

  async previewRestoreTargetPath(userId: string, revision: NoteRevision): Promise<string> {
    const targetPath = await this.computeRestoreTargetPath(userId, revision);
    return normalizeVaultPath(targetPath);
  }

  async restoreRevisionSnapshotCas(
    userId: string,
    revision: NoteRevision,
    revisionId: string,
    commit: EncryptedRestoreCommit,
  ): Promise<RestoreSnapshotCasResult> {
    const targetPath = await this.computeRestoreTargetPath(userId, revision);
    const normalizedPath = normalizeVaultPath(targetPath);
    const expectedTarget = normalizeVaultPath(commit.expectedTargetPath);
    const expectedAad = normalizeVaultPath(commit.aadPath);
    if (expectedTarget !== normalizedPath || expectedAad !== normalizedPath) {
      return {
        ok: false,
        reason: "target_mismatch",
        actualTargetPath: normalizedPath,
      };
    }

    const historicalPath = normalizeVaultPath(revision.path);
    const occupantNoteId = (path: string) => {
      const record = this.getStoredAtPath(userId, path);
      return record?.deleted ? undefined : record?.noteId;
    };
    assertRestorePathsAvailable(
      revision.noteId,
      [historicalPath, normalizedPath],
      occupantNoteId,
    );

    const note = this.notesById.get(noteIdentityKey(userId, revision.noteId));
    const allRevisions = await this.listRevisions(userId, revision.noteId);
    const appliedHead = note ? headFromStored(note) : null;
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, allRevisions);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    const now = Date.now();

    const restoreRevisionEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: commit.revisionMarkdown,
      operation: "update",
      parentRevisionIds: revisionParentIds(parentHead),
      meta: { restoredFromRevisionId: revisionId },
    });
    this.appendRevision(userId, restoreRevisionEntry);

    const releasedPath = this.releaseRetainedHeadAwayFromPath(
      userId,
      revision.noteId,
      normalizedPath,
    );

    if (note && !note.deleted && normalizeVaultPath(note.path) === normalizedPath) {
      note.content = commit.noteContent;
      note.path = normalizedPath;
      note.currentRevisionId = restoreRevisionEntry.revisionId;
      note.updatedAt = now;
      this.putStored(note);
      if (releasedPath) {
        await this.searchIndex.remove(userId, releasedPath);
      }
      await upsertSearchDocument(this.searchIndex, userId, normalizedPath, commit.noteContent, {
        embeddingsEnabled: false,
        updatedAt: now,
      });
      return { ok: true, head: headFromStored(note) };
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
      content: commit.noteContent,
      currentRevisionId: restoreRevisionEntry.revisionId,
      createdAt: parentHead?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    this.putStored(stored);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, commit.noteContent, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
    return { ok: true, head };
  }

  async restoreRevisionSnapshot(
    userId: string,
    revision: NoteRevision,
    revisionId = revision.revisionId,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ): Promise<NoteHead> {
    const content = overrides?.noteContent ?? resolveRestoreContent(revision);
    const revisionMarkdown = overrides?.revisionMarkdown ?? content;
    const target = await this.previewRestoreTargetPath(userId, revision);
    const result = await this.restoreRevisionSnapshotCas(userId, revision, revisionId, {
      expectedTargetPath: target,
      aadPath: target,
      noteContent: content,
      revisionMarkdown,
    });
    if (!result.ok) {
      throw new Error(`restore_snapshot_cas_failed:${result.reason}`);
    }
    return result.head;
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const revision = await this.getRevision(userId, revisionId);
    if (!revision) {
      throw new Error(`Revision not found: ${revisionId}`);
    }
    const content = resolveRestoreContent(revision);
    const note = this.notesById.get(noteIdentityKey(userId, revision.noteId));
    const allRevisions = await this.listRevisions(userId, revision.noteId);
    const appliedHead = note ? headFromStored(note) : null;
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, allRevisions);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    const targetPath = restoreDestinationPath(parentHead, revision.path);

    const historicalPath = normalizeVaultPath(revision.path);
    const normalizedPath = normalizeVaultPath(targetPath);
    const occupantNoteId = (path: string) => {
      const record = this.getStoredAtPath(userId, path);
      return record?.deleted ? undefined : record?.noteId;
    };
    assertRestorePathsAvailable(
      revision.noteId,
      [historicalPath, normalizedPath],
      occupantNoteId,
    );

    const now = Date.now();

    const restoreRevisionEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "update",
      parentRevisionIds: revisionParentIds(parentHead),
      meta: { restoredFromRevisionId: revisionId },
    });
    this.appendRevision(userId, restoreRevisionEntry);

    const releasedPath = this.releaseRetainedHeadAwayFromPath(
      userId,
      revision.noteId,
      normalizedPath,
    );

    if (note && !note.deleted && normalizeVaultPath(note.path) === normalizedPath) {
      note.content = content;
      note.path = normalizedPath;
      note.currentRevisionId = restoreRevisionEntry.revisionId;
      note.updatedAt = now;
      this.putStored(note);
      if (releasedPath) {
        await this.searchIndex.remove(userId, releasedPath);
      }
      await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
        embeddingsEnabled: false,
        updatedAt: now,
      });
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
      createdAt: parentHead?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    this.putStored(stored);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
    return head;
  }

  async commitMergeRevision(userId: string, commit: MergeRevisionCommit): Promise<NoteHead> {
    const normalizedPath = normalizeVaultPath(commit.path);
    const now = Date.now();
    const note = this.notesById.get(noteIdentityKey(userId, commit.noteId));
    const mergeRevision = createNoteRevision({
      noteId: commit.noteId,
      path: normalizedPath,
      markdown: commit.revisionMarkdown,
      operation: "merge",
      parentRevisionIds: [...commit.parentRevisionIds],
      meta: commit.meta,
    });
    this.appendRevision(userId, mergeRevision);

    const occupant = this.getStoredAtPath(userId, normalizedPath);
    if (occupant && occupant.noteId !== commit.noteId && !occupant.deleted) {
      throw new Error(`merge_path_occupied:${normalizedPath}`);
    }

    const releasedPath = this.releaseRetainedHeadAwayFromPath(
      userId,
      commit.noteId,
      normalizedPath,
    );

    if (note) {
      if (
        occupant &&
        normalizeVaultPath(occupant.path) !== normalizedPath &&
        occupant.noteId === commit.noteId
      ) {
        this.notesByPath.delete(vaultStorageKey(userId, normalizeVaultPath(note.path)));
      }
      note.path = normalizedPath;
      note.content = commit.noteContent;
      note.currentRevisionId = mergeRevision.revisionId;
      note.updatedAt = now;
      note.deleted = false;
      this.putStored(note);
    } else {
      const stored: StoredNote = {
        userId,
        noteId: commit.noteId,
        path: normalizedPath,
        content: commit.noteContent,
        currentRevisionId: mergeRevision.revisionId,
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };
      this.putStored(stored);
    }

    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, commit.noteContent, {
      embeddingsEnabled: false,
      updatedAt: now,
    });
    return (await this.getNoteHeadById(userId, commit.noteId))!;
  }

  async patchNoteContentAtPath(
    userId: string,
    path: string,
    content: string,
  ): Promise<"written" | "missing"> {
    const note = this.getStoredAtPath(userId, path);
    if (!note || note.deleted) {
      return "missing";
    }
    note.content = content;
    note.updatedAt = Date.now();
    this.putStored(note);
    return "written";
  }

  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const rows: { path: string; updatedAt: number }[] = [];
    for (const note of this.notesByPath.values()) {
      if (note.userId === userId && !note.deleted) {
        rows.push({ path: note.path, updatedAt: note.updatedAt });
      }
    }
    return rows;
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

  async patchRevisionMarkdown(
    userId: string,
    revisionId: string,
    markdown: string,
  ): Promise<"written" | "missing"> {
    const revision = await this.getRevision(userId, revisionId);
    if (!revision) return "missing";
    revision.markdown = markdown;
    const list = this.revisionsByNote.get(noteIdentityKey(userId, revision.noteId));
    if (!list) return "missing";
    const index = list.findIndex((entry) => entry.revisionId === revisionId);
    if (index >= 0) {
      list[index] = revision;
      return "written";
    }
    return "missing";
  }

  async compareAndSetNoteContent(
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    return this.withMutationLock(async () => {
      const existing = await this.read(userId, path);
      if (existing === null) return "missing";
      if (!(await this.exists(userId, path))) return "deleted";
      if (existing !== expectedContent) return "conflict";
      await this.patchNoteContentAtPath(userId, path, nextContent);
      return "written";
    });
  }

  async compareAndSetRevisionMarkdown(
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    return this.withMutationLock(async () => {
      const revision = await this.getRevision(userId, revisionId);
      if (!revision) return "missing";
      if (revision.markdown !== expectedMarkdown) return "conflict";
      await this.patchRevisionMarkdown(userId, revisionId, nextMarkdown);
      return "written";
    });
  }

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
    return this.withMutationLock(async () => {
      const revision = await this.getRevision(userId, revisionId);
      if (!revision) return { status: "missing" as const };
      if (revision.markdown !== expectedContent) {
        return { status: "conflict" as const, revision: "conflict" as const };
      }
      const note = this.getStoredAtPath(userId, path);
      if (!note) return { status: "missing" as const };
      if (note.deleted) return { status: "deleted" as const };
      if (note.content !== expectedContent) {
        return { status: "conflict" as const, note: "conflict" as const };
      }
      revision.markdown = nextContent;
      const list = this.revisionsByNote.get(noteIdentityKey(userId, revision.noteId));
      if (list) {
        const index = list.findIndex((entry) => entry.revisionId === revisionId);
        if (index >= 0) list[index] = revision;
      }
      note.content = nextContent;
      note.updatedAt = Date.now();
      return { status: "written" as const };
    });
  }

  async purgePlaintextRevisionsForUser(userId: string): Promise<number> {
    const { isEncryptedNoteEnvelope } = await import("@/lib/crypto/note-envelope");
    const { HostedPlaintextPurgeBlockedError } = await import("./hosted-seal-state");

    let unsealedNotes = 0;
    for (const note of this.notesByPath.values()) {
      if (note.userId !== userId || note.deleted) continue;
      if (!isEncryptedNoteEnvelope(note.content)) {
        unsealedNotes += 1;
      }
    }
    if (unsealedNotes > 0) {
      throw new HostedPlaintextPurgeBlockedError({
        unsealedNoteCount: unsealedNotes,
        unsealedRevisionCount: 0,
      });
    }

    const protectedHeadRevisionIds = new Set<string>();
    for (const note of this.notesByPath.values()) {
      if (note.userId === userId && note.currentRevisionId) {
        protectedHeadRevisionIds.add(note.currentRevisionId);
      }
    }

    const revisions = await this.listAllRevisionsForUser(userId);
    let purged = 0;
    for (const revision of revisions) {
      if (isEncryptedNoteEnvelope(revision.markdown)) {
        continue;
      }
      if (protectedHeadRevisionIds.has(revision.revisionId)) {
        continue;
      }
      const key = noteIdentityKey(userId, revision.noteId);
      const list = this.revisionsByNote.get(key);
      if (!list) continue;
      this.revisionsByNote.set(
        key,
        list.filter((entry) => entry.revisionId !== revision.revisionId),
      );
      purged += 1;
    }
    return purged;
  }
}