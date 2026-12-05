import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultStorage,
} from "@/types/vault";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { scheduleRelaySyncAfterRevision } from "./relay-sync-hook";

function requireRevisions(storage: VaultStorage): RevisionCapableVaultStorage {
  if (!isRevisionCapableStorage(storage)) {
    throw new Error("relay_outbox_requires_revision_storage");
  }
  return storage;
}

/** Enqueues relay outbox rows after successful revision commits. */
export class RelayOutboxVaultStorage implements RevisionCapableVaultStorage {
  private readonly revisionInner: RevisionCapableVaultStorage;

  constructor(private readonly inner: VaultStorage) {
    this.revisionInner = requireRevisions(inner);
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

  async write(userId: string, path: string, content: string): Promise<void> {
    await this.inner.write(userId, path, content);
    await this.notifyLatestRevision(userId, path);
  }

  async delete(userId: string, path: string): Promise<void> {
    const head = await this.revisionInner.getNoteHead(userId, path);
    await this.inner.delete(userId, path);
    if (!head) return;
    const revisions = await this.revisionInner.listRevisions(userId, head.noteId);
    const tombstone = [...revisions]
      .reverse()
      .find((rev) => rev.operation === "delete");
    if (tombstone) scheduleRelaySyncAfterRevision(userId, tombstone);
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
    await this.notifyRevisionId(userId, head.currentRevisionId!);
    return head;
  }

  listRevisions(userId: string, noteId: string) {
    return this.revisionInner.listRevisions(userId, noteId);
  }

  getRevision(userId: string, revisionId: string) {
    return this.revisionInner.getRevision(userId, revisionId);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const head = await this.revisionInner.restoreRevision(userId, revisionId);
    await this.notifyRevisionId(userId, revisionId);
    return head;
  }
}