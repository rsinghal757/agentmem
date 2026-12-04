import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
} from "@/types/vault";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";
import {
  buildHeadForCreate,
  createNoteRevision,
  newNoteId,
  resolveRestoreContent,
  revisionParentIds,
  findHeadRevision,
  sortRevisionsChronologically,
} from "./note-revision-engine";

export const VAULT_IDB_NAME = "agentmem-vault";
export const VAULT_IDB_VERSION = 2;
export const VAULT_IDB_STORE = "notes";
export const VAULT_IDB_REVISIONS_STORE = "revisions";

export interface VaultNoteRecord {
  key: string;
  userId: string;
  path: string;
  content: string;
  noteId: string;
  currentRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface VaultRevisionRecord extends NoteRevision {
  key: string;
  userId: string;
}

type IdbFactoryLike = Pick<IDBFactory, "open">;

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTransactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function revisionRecordKey(userId: string, revisionId: string): string {
  return `${userId}\0rev\0${revisionId}`;
}

function headFromRecord(record: VaultNoteRecord): NoteHead {
  return {
    userId: record.userId,
    noteId: record.noteId,
    path: record.path,
    currentRevisionId: record.currentRevisionId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    deleted: record.deleted,
  };
}

/** Browser IndexedDB implementation of {@link RevisionCapableVaultStorage}. */
export class IndexedDbVaultStorage implements RevisionCapableVaultStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory: IdbFactoryLike =
      globalThis.indexedDB as IdbFactoryLike,
  ) {}

  async clearUserNotes(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    const noteStore = tx.objectStore(VAULT_IDB_STORE);
    const records = (await idbRequest(noteStore.index("by_user").getAll(userId))) as VaultNoteRecord[];
    for (const record of records) {
      noteStore.delete(record.key);
    }

    const revisionStore = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const revisions = (await idbRequest(
      revisionStore.index("by_user").getAll(userId),
    )) as VaultRevisionRecord[];
    for (const revision of revisions) {
      revisionStore.delete(revision.key);
    }
    await idbTransactionDone(tx);
  }

  async clear(): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    tx.objectStore(VAULT_IDB_STORE).clear();
    tx.objectStore(VAULT_IDB_REVISIONS_STORE).clear();
    await idbTransactionDone(tx);
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(VAULT_IDB_NAME, VAULT_IDB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
            const store = db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
            store.createIndex("by_user", "userId", { unique: false });
            store.createIndex("by_user_updated", ["userId", "updatedAt"], {
              unique: false,
            });
            store.createIndex("by_user_note_id", ["userId", "noteId"], {
              unique: true,
            });
          } else {
            const tx = request.transaction;
            if (!tx) return;
            const store = tx.objectStore(VAULT_IDB_STORE);
            if (!store.indexNames.contains("by_user_note_id")) {
              store.createIndex("by_user_note_id", ["userId", "noteId"], {
                unique: true,
              });
            }
          }

          if (!db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) {
            const revStore = db.createObjectStore(VAULT_IDB_REVISIONS_STORE, {
              keyPath: "key",
            });
            revStore.createIndex("by_user", "userId", { unique: false });
            revStore.createIndex("by_user_note", ["userId", "noteId"], {
              unique: false,
            });
            revStore.createIndex("by_revision_id", "revisionId", { unique: true });
          }

          const upgradeTx = request.transaction;
          if (upgradeTx && db.objectStoreNames.contains(VAULT_IDB_STORE)) {
            const noteStore = upgradeTx.objectStore(VAULT_IDB_STORE);
            const revisionStore = upgradeTx.objectStore(VAULT_IDB_REVISIONS_STORE);
            const cursorReq = noteStore.openCursor();
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor) return;
              const legacy = cursor.value as VaultNoteRecord & {
                noteId?: string;
                currentRevisionId?: string | null;
                createdAt?: number;
              };
              const now = legacy.updatedAt ?? Date.now();
              if (!legacy.noteId) {
                const noteId = newNoteId();
                const revision = createNoteRevision({
                  noteId,
                  path: legacy.path,
                  markdown: legacy.content,
                  operation: "create",
                  parentRevisionIds: [],
                  timestamp: now,
                });
                legacy.noteId = noteId;
                legacy.currentRevisionId = revision.revisionId;
                legacy.createdAt = now;
                revisionStore.put({
                  ...revision,
                  key: revisionRecordKey(legacy.userId, revision.revisionId),
                  userId: legacy.userId,
                });
                cursor.update(legacy);
              }
              cursor.continue();
            };
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("Failed to open IndexedDB"));
      });
    }
    return this.dbPromise;
  }

  private async getRecord(
    userId: string,
    filePath: string,
  ): Promise<VaultNoteRecord | undefined> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const record = await idbRequest<VaultNoteRecord | undefined>(
      tx.objectStore(VAULT_IDB_STORE).get(vaultStorageKey(userId, filePath)),
    );
    await idbTransactionDone(tx);
    return record;
  }

  private async putRevision(
    userId: string,
    revision: NoteRevision,
    stores: { notes: IDBObjectStore; revisions: IDBObjectStore },
  ): Promise<void> {
    const record: VaultRevisionRecord = {
      ...revision,
      key: revisionRecordKey(userId, revision.revisionId),
      userId,
    };
    stores.revisions.put(record);
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    const record = await this.getRecord(userId, normalizeVaultPath(path));
    return record ? headFromRecord(record) : null;
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const index = tx.objectStore(VAULT_IDB_STORE).index("by_user_note_id");
    const record = await idbRequest<VaultNoteRecord | undefined>(
      index.get([userId, noteId]),
    );
    await idbTransactionDone(tx);
    if (record) {
      return headFromRecord(record);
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
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const records = await idbRequest<VaultNoteRecord[]>(
      tx.objectStore(VAULT_IDB_STORE).index("by_user").getAll(userId),
    );
    await idbTransactionDone(tx);
    return records.filter((r) => !r.deleted).map(headFromRecord);
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readonly");
    const records = await idbRequest<VaultRevisionRecord[]>(
      tx.objectStore(VAULT_IDB_REVISIONS_STORE).index("by_user_note").getAll([userId, noteId]),
    );
    await idbTransactionDone(tx);
    return records.map(({ key: _key, userId: _userId, ...revision }) => revision);
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readonly");
    const record = await idbRequest<VaultRevisionRecord | undefined>(
      tx.objectStore(VAULT_IDB_REVISIONS_STORE).get(revisionRecordKey(userId, revisionId)),
    );
    await idbTransactionDone(tx);
    if (!record) return null;
    const { key: _key, userId: _userId, ...revision } = record;
    return revision;
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const record = await this.getRecord(userId, filePath);
    if (!record || record.deleted) return null;
    return record.content;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();
    const existing = await this.getRecord(userId, normalizedPath);

    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    if (existing && !existing.deleted) {
      const revision = createNoteRevision({
        noteId: existing.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      });
      await this.putRevision(userId, revision, { notes, revisions });
      const updated: VaultNoteRecord = {
        ...existing,
        content,
        currentRevisionId: revision.revisionId,
        updatedAt: now,
      };
      notes.put(updated);
      await idbTransactionDone(tx);
      return;
    }

    const createRev = createNoteRevision({
      noteId: "pending",
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
    });
    const head = buildHeadForCreate(userId, normalizedPath, createRev.revisionId, now);
    const revision = createNoteRevision({
      noteId: head.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "create",
      parentRevisionIds: [],
      revisionId: createRev.revisionId,
    });
    await this.putRevision(userId, revision, { notes, revisions });

    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content,
      noteId: head.noteId,
      currentRevisionId: revision.revisionId,
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    await idbTransactionDone(tx);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const existing = await this.getRecord(userId, normalizedPath);
    if (!existing || existing.deleted) return;

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: normalizedPath,
      markdown: existing.content,
      operation: "delete",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
    });
    await this.putRevision(userId, revision, { notes, revisions });
    notes.delete(vaultStorageKey(userId, normalizedPath));
    await idbTransactionDone(tx);
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);
    const existing = await this.getRecord(userId, from);
    if (!existing || existing.deleted) {
      throw new Error(`Cannot move missing note: ${from}`);
    }
    if (await this.exists(userId, to)) {
      throw new Error(`Target path already exists: ${to}`);
    }

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: existing.content,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      meta: { fromPath: from },
    });
    await this.putRevision(userId, revision, { notes, revisions });

    notes.delete(vaultStorageKey(userId, from));
    const moved: VaultNoteRecord = {
      ...existing,
      key: vaultStorageKey(userId, to),
      path: to,
      currentRevisionId: revision.revisionId,
      updatedAt: now,
    };
    notes.put(moved);
    await idbTransactionDone(tx);
    return headFromRecord(moved);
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

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const restoreEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: content,
      operation: "update",
      parentRevisionIds: revisionParentIds(headById),
      meta: { restoredFromRevisionId: revisionId },
    });
    await this.putRevision(userId, restoreEntry, { notes, revisions });

    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content,
      noteId: revision.noteId,
      currentRevisionId: restoreEntry.revisionId,
      createdAt: headById?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    await idbTransactionDone(tx);
    return headFromRecord(record);
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const store = tx.objectStore(VAULT_IDB_STORE);
    const index = store.index("by_user");
    const records = await idbRequest<VaultNoteRecord[]>(index.getAll(userId));
    await idbTransactionDone(tx);

    const paths = records.filter((r) => !r.deleted).map((r) => r.path);
    return filterVaultListedPaths(paths, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    const record = await this.getRecord(userId, filePath);
    return record !== undefined && !record.deleted;
  }

  async listWithUpdatedAt(userId: string): Promise<
    { path: string; updatedAt: number }[]
  > {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const records = await idbRequest<VaultNoteRecord[]>(
      tx.objectStore(VAULT_IDB_STORE).index("by_user").getAll(userId),
    );
    await idbTransactionDone(tx);
    return records
      .filter((r) => !r.deleted)
      .map((r) => ({ path: r.path, updatedAt: r.updatedAt }));
  }
}