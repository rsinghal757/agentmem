import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
  VaultStorage,
} from "@/types/vault";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { scheduleRelaySyncAfterRevision } from "./relay-sync-hook";

function requireRevisions(storage: VaultStorage): RevisionCapableVaultStorage {
  if (!isRevisionCapableStorage(storage)) {
    throw new Error("relay_outbox_requires_revision_storage");
  }
  return storage;
}

type StorageWithVaultExtensions = VaultStorage & {
  getUnderlyingStorage?: () => VaultStorage;
  getSearchIndex?: () => VaultSearchIndex;
  listWithUpdatedAt?: (
    userId: string,
  ) => Promise<{ path: string; updatedAt: number }[]>;
};

/** Enqueues relay outbox rows after successful revision commits. */
export class RelayOutboxVaultStorage implements RevisionCapableVaultStorage {
  private readonly revisionInner: RevisionCapableVaultStorage;

  constructor(private readonly inner: VaultStorage) {
    this.revisionInner = requireRevisions(inner);
  }

  getUnderlyingStorage(): VaultStorage {
    return this.inner;
  }

  getSearchIndex(): VaultSearchIndex {
    const extended = this.inner as StorageWithVaultExtensions;
    if (typeof extended.getSearchIndex !== "function") {
      throw new Error("relay_outbox_underlying_missing_search_index");
    }
    return extended.getSearchIndex();
  }

  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const extended = this.inner as StorageWithVaultExtensions;
    if (typeof extended.listWithUpdatedAt !== "function") {
      throw new Error("relay_outbox_underlying_missing_updated_at");
    }
    return extended.listWithUpdatedAt(userId);
  }

  private async notifyLatestRevision(userId: string, path: string): Promise<void> {
    const head = await this.revisionInner.getNoteHead(userId, path);
    if (!head?.currentRevisionId) return;
    const revision = await this.revisionInner.getRevision(userId, head.currentRevisionId);
    if (revision) scheduleRelaySyncAfterRevision(userId, revision);
  }

  private async notifyRevisionId(userId: string, revisionId: string): Promise<void> {
    const revision = await this.revisionInner.getRevision(userId, revisionId);
    if (revision) scheduleRelaySyncAfterRevision(userId, revision);
  }

  read(userId: string, path: string) {
    return this.inner.read(userId, path);
  }

  readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    if (typeof this.revisionInner.readNoteSnapshot === "function") {
      return this.revisionInner.readNoteSnapshot(userId, path);
    }
    return Promise.resolve(null);
  }

  async write(userId: string, path: string, content: string): Promise<void> {
    await this.inner.write(userId, path, content);
    await this.notifyLatestRevision(userId, path);
  }

  async writeWithExpectedRevision(
    userId: string,
    path: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    if (typeof this.revisionInner.writeWithExpectedRevision !== "function") {
      throw new Error("relay_outbox_underlying_missing_expected_revision_write");
    }
    const outcome = await this.revisionInner.writeWithExpectedRevision(
      userId,
      path,
      content,
      expectedRevisionId,
    );
    if (outcome === "written") {
      await this.notifyLatestRevision(userId, path);
    }
    return outcome;
  }

  async writeCreateOnly(
    userId: string,
    path: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    if (typeof this.revisionInner.writeCreateOnly !== "function") {
      throw new Error("relay_outbox_underlying_missing_create_only_write");
    }
    const outcome = await this.revisionInner.writeCreateOnly(
      userId,
      path,
      content,
    );
    if (outcome === "created") {
      await this.notifyLatestRevision(userId, path);
    }
    return outcome;
  }

  async delete(userId: string, path: string): Promise<void> {
    const head = await this.revisionInner.getNoteHead(userId, path);
    const parentRevisionId = head?.currentRevisionId ?? null;
    await this.inner.delete(userId, path);
    if (!head || !parentRevisionId) return;
    const revisions = await this.revisionInner.listRevisions(userId, head.noteId);
    const tombstone = revisions.find(
      (rev) =>
        rev.operation === "delete" &&
        rev.parentRevisionIds.length === 1 &&
        rev.parentRevisionIds[0] === parentRevisionId,
    );
    if (tombstone) scheduleRelaySyncAfterRevision(userId, tombstone);
  }

  async deleteWithExpectedRevision(
    userId: string,
    path: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    if (typeof this.revisionInner.deleteWithExpectedRevision !== "function") {
      throw new Error("relay_outbox_underlying_missing_expected_revision_delete");
    }
    const head = await this.revisionInner.getNoteHead(userId, path);
    const parentRevisionId = head?.currentRevisionId ?? null;
    const outcome = await this.revisionInner.deleteWithExpectedRevision(
      userId,
      path,
      expectedRevisionId,
    );
    if (outcome !== "deleted" || !head || !parentRevisionId) {
      return outcome;
    }
    const revisions = await this.revisionInner.listRevisions(userId, head.noteId);
    const tombstone = revisions.find(
      (rev) =>
        rev.operation === "delete" &&
        rev.parentRevisionIds.length === 1 &&
        rev.parentRevisionIds[0] === parentRevisionId,
    );
    if (tombstone) scheduleRelaySyncAfterRevision(userId, tombstone);
    return outcome;
  }

  list(userId: string, directory: string, recursive: boolean) {
    return this.inner.list(userId, directory, recursive);
  }

  exists(userId: string, path: string) {
    return this.inner.exists(userId, path);
  }

  getNoteHead(userId: string, path: string) {
    return this.revisionInner.getNoteHead(userId, path);
  }

  getNoteHeadById(userId: string, noteId: string) {
    return this.revisionInner.getNoteHeadById(userId, noteId);
  }

  listNoteHeads(userId: string) {
    return this.revisionInner.listNoteHeads(userId);
  }

  async moveNote(userId: string, fromPath: string, toPath: string): Promise<NoteHead> {
    const head = await this.revisionInner.moveNote(userId, fromPath, toPath);
    if (head.currentRevisionId) {
      await this.notifyRevisionId(userId, head.currentRevisionId);
    }
    return head;
  }

  listRevisions(userId: string, noteId: string) {
    return this.revisionInner.listRevisions(userId, noteId);
  }

  listAllRevisionsForUser(userId: string) {
    return this.revisionInner.listAllRevisionsForUser(userId);
  }

  getRevision(userId: string, revisionId: string) {
    return this.revisionInner.getRevision(userId, revisionId);
  }

  async applySyncedRevision(userId: string, revision: NoteRevision) {
    return this.revisionInner.applySyncedRevision(userId, revision);
  }

  async storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void> {
    await this.revisionInner.storeOrphanRevision(userId, revision);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const head = await this.revisionInner.restoreRevision(userId, revisionId);
    if (head.currentRevisionId) {
      await this.notifyRevisionId(userId, head.currentRevisionId);
    }
    return head;
  }

  async commitMergeRevision(
    userId: string,
    commit: import("@/lib/vault/revision-cas").MergeRevisionCommit,
  ): Promise<NoteHead> {
    const head = await this.revisionInner.commitMergeRevision(userId, commit);
    if (head.currentRevisionId) {
      await this.notifyRevisionId(userId, head.currentRevisionId);
    } else {
      await this.notifyLatestRevision(userId, head.path);
    }
    return head;
  }
}