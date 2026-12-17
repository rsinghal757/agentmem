import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
} from "@/types/vault";
import { IndexedDbVaultSearchIndex } from "@/lib/vault/retrieval/indexeddb-search-index";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import { readVaultRetrievalSettings } from "@/lib/vault/retrieval/settings";
import { normalizeVaultPath } from "./paths";
import { VaultSyncPathCollisionError } from "./errors";
import { abortIdbTransaction } from "./idb-transaction";
import { liveParentsMatchRevision, type SyncApplyResult } from "./sync-apply-cas";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";
import {
  assertRestorePathsAvailable,
  buildHeadForCreate,
  createNoteRevision,
  resolveRestoreContent,
  revisionParentIds,
  headFromRevisionGraph,
  resolveParentHeadForRestore,
  restoreDestinationPath,
} from "./note-revision-engine";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import type {
  EncryptedMoveCommit,
  EncryptedRestoreCommit,
  MoveNoteCasResult,
  RestoreSnapshotCasResult,
} from "@/lib/vault/revision-cas";
import {
  VAULT_IDB_NAME,
  VAULT_IDB_NOTE_HEADS_STORE,
  VAULT_IDB_REVISIONS_STORE,
  VAULT_IDB_STORE,
  VAULT_IDB_VERSION,
  VAULT_SEARCH_IDB_STORE,
  noteHeadRecordKey,
  noteHeadRowFromNoteRow,
  revisionRecordKey,
  runVaultIdbUpgrade,
} from "./indexeddb-vault-schema";

export {
  VAULT_IDB_NAME,
  VAULT_IDB_NOTE_HEADS_STORE,
  VAULT_IDB_REVISIONS_STORE,
  VAULT_IDB_STORE,
  VAULT_IDB_VERSION,
  VAULT_SEARCH_IDB_STORE,
} from "./indexeddb-vault-schema";

const VAULT_CORE_MUTATION_STORES = [
  VAULT_IDB_STORE,
  VAULT_IDB_REVISIONS_STORE,
  VAULT_IDB_NOTE_HEADS_STORE,
] as const;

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

function syncNoteHeadRow(noteHeads: IDBObjectStore, record: VaultNoteRecord): void {
  noteHeads.put(noteHeadRowFromNoteRow(record));
}

async function getNoteHeadRowFromStore(
  noteHeads: IDBObjectStore,
  userId: string,
  noteId: string,
): Promise<VaultNoteRecord | undefined> {
  return idbRequest<VaultNoteRecord | undefined>(
    noteHeads.get(noteHeadRecordKey(userId, noteId)),
  );
}

async function syncSearchAfterMutation(
  searchIndex: IndexedDbVaultSearchIndex,
  userId: string,
  path: string,
  content: string,
  updatedAt: number,
): Promise<void> {
  const retrieval = readVaultRetrievalSettings();
  await upsertSearchDocument(searchIndex, userId, path, content, {
    updatedAt,
    embeddingsEnabled: retrieval.localEmbeddingsEnabled,
  });
}

/** Browser IndexedDB implementation of {@link RevisionCapableVaultStorage}. */
export class IndexedDbVaultStorage implements RevisionCapableVaultStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly searchIndex: IndexedDbVaultSearchIndex;

  constructor(
    private readonly factory: IdbFactoryLike =
      globalThis.indexedDB as IdbFactoryLike,
    private readonly dbName: string = VAULT_IDB_NAME,
  ) {
    this.searchIndex = new IndexedDbVaultSearchIndex(() => this.openDatabase());
  }

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  async clearUserNotes(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const noteStore = tx.objectStore(VAULT_IDB_STORE);
    const noteHeadStore = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const records = (await idbRequest(noteStore.index("by_user").getAll(userId))) as VaultNoteRecord[];
    for (const record of records) {
      noteStore.delete(record.key);
    }
    const headRows = (await idbRequest(
      noteHeadStore.index("by_user").getAll(userId),
    )) as VaultNoteRecord[];
    for (const row of headRows) {
      noteHeadStore.delete(row.key);
    }

    const revisionStore = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const revisions = (await idbRequest(
      revisionStore.index("by_user").getAll(userId),
    )) as VaultRevisionRecord[];
    for (const revision of revisions) {
      revisionStore.delete(revision.key);
    }
    await idbTransactionDone(tx);
    await this.searchIndex.removeAllForUser(userId);
  }

  async clear(): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    tx.objectStore(VAULT_IDB_STORE).clear();
    tx.objectStore(VAULT_IDB_REVISIONS_STORE).clear();
    tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE).clear();
    await idbTransactionDone(tx);
    await this.searchIndex.clear();
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(this.dbName, VAULT_IDB_VERSION);
        request.onupgradeneeded = (event) => {
          const db = request.result;
          runVaultIdbUpgrade(db, request.transaction, event.oldVersion);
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
    const record = await this.getRecordFromStore(
      tx.objectStore(VAULT_IDB_STORE),
      userId,
      filePath,
    );
    await idbTransactionDone(tx);
    return record;
  }

  private async getRecordFromStore(
    notes: IDBObjectStore,
    userId: string,
    filePath: string,
  ): Promise<VaultNoteRecord | undefined> {
    const normalizedPath = normalizeVaultPath(filePath);
    return idbRequest<VaultNoteRecord | undefined>(
      notes.get(vaultStorageKey(userId, normalizedPath)),
    );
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
    if (!record || record.deleted) return null;
    return headFromRecord(record);
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_NOTE_HEADS_STORE, "readonly");
    const record = await getNoteHeadRowFromStore(
      tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE),
      userId,
      noteId,
    );
    await idbTransactionDone(tx);
    return record ? headFromRecord(record) : null;
  }

  async listNoteHeads(userId: string): Promise<NoteHead[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_NOTE_HEADS_STORE, "readonly");
    const records = await idbRequest<VaultNoteRecord[]>(
      tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE).index("by_user").getAll(userId),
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

  /** Persist a revision without mutating the materialized note head (sync branch). */
  async storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readwrite");
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const record: VaultRevisionRecord = {
      ...revision,
      key: revisionRecordKey(userId, revision.revisionId),
      userId,
    };
    revisions.put(record);
    await idbTransactionDone(tx);
  }

  private async resolveLiveHeadInApplyTx(
    noteHeads: IDBObjectStore,
    userId: string,
    noteId: string,
  ): Promise<NoteHead | null> {
    const record = await getNoteHeadRowFromStore(noteHeads, userId, noteId);
    return record ? headFromRecord(record) : null;
  }

  /** Drop a path-keyed materialized row when the note's applied head lives elsewhere. */
  private async releaseRetainedHeadAwayFromPath(
    notes: IDBObjectStore,
    noteHeads: IDBObjectStore,
    userId: string,
    noteId: string,
    targetPath: string,
  ): Promise<string | null> {
    const retained = await getNoteHeadRowFromStore(noteHeads, userId, noteId);
    if (!retained) return null;
    const retainedPath = normalizeVaultPath(retained.path);
    const normalizedTarget = normalizeVaultPath(targetPath);
    if (retainedPath === normalizedTarget) return null;
    const occupant = await idbRequest<VaultNoteRecord | undefined>(
      notes.get(vaultStorageKey(userId, retainedPath)),
    );
    if (occupant && occupant.noteId !== noteId) {
      return null;
    }
    if (occupant) {
      notes.delete(vaultStorageKey(userId, retainedPath));
    }
    return occupant ? retainedPath : null;
  }

  private assertSyncDestinationPathAllowed(
    transaction: IDBTransaction,
    occupant: VaultNoteRecord | undefined,
    revision: NoteRevision,
    path: string,
  ): void {
    if (!occupant || occupant.deleted) return;
    if (occupant.noteId !== revision.noteId) {
      abortIdbTransaction(
        transaction,
        new VaultSyncPathCollisionError(path, revision.noteId, occupant.noteId),
      );
    }
  }

  async applySyncedRevision(userId: string, revision: NoteRevision): Promise<SyncApplyResult> {
    const normalizedPath = normalizeVaultPath(revision.path);
    const db = await this.openDatabase();
    const timestamp = revision.timestamp ?? Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const revisionCtx = { notes, revisions };

  const archiveOnParentConflict = async (): Promise<SyncApplyResult> => {
    await this.putRevision(userId, revision, revisionCtx);
    await idbTransactionDone(tx);
    return "conflict";
  };

    if (revision.operation === "delete") {
      const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
      this.assertSyncDestinationPathAllowed(tx, existing, revision, normalizedPath);
      const liveHead = await this.resolveLiveHeadInApplyTx(noteHeads, userId, revision.noteId);
      if (!liveParentsMatchRevision(liveHead, revision)) {
        return archiveOnParentConflict();
      }
      if (existing) {
        const tombstone = {
          ...existing,
          deleted: true,
          currentRevisionId: revision.revisionId,
          updatedAt: timestamp,
        };
        notes.put(tombstone);
        syncNoteHeadRow(noteHeads, tombstone);
      } else {
        const tombstone = {
          key: vaultStorageKey(userId, normalizedPath),
          userId,
          path: normalizedPath,
          content: revision.markdown,
          noteId: revision.noteId,
          currentRevisionId: revision.revisionId,
          createdAt: timestamp,
          updatedAt: timestamp,
          deleted: true,
        };
        notes.put(tombstone);
        syncNoteHeadRow(noteHeads, tombstone);
      }
      await this.putRevision(userId, revision, revisionCtx);
      await idbTransactionDone(tx);
      await this.searchIndex.remove(userId, normalizedPath);
      return "applied";
    }

    if (revision.operation === "move") {
      let searchRemoveFrom: string | null = null;
      const fromPathRaw = revision.meta?.fromPath;
      const target = await this.getRecordFromStore(notes, userId, normalizedPath);
      this.assertSyncDestinationPathAllowed(tx, target, revision, normalizedPath);
      const liveHead = await this.resolveLiveHeadInApplyTx(noteHeads, userId, revision.noteId);
      if (!liveParentsMatchRevision(liveHead, revision)) {
        return archiveOnParentConflict();
      }
      if (typeof fromPathRaw === "string" && fromPathRaw.length > 0) {
        const fromPath = normalizeVaultPath(fromPathRaw);
        const source = await this.getRecordFromStore(notes, userId, fromPath);
        if (source && source.noteId === revision.noteId) {
          notes.delete(vaultStorageKey(userId, fromPath));
          searchRemoveFrom = fromPath;
        }
      }
      const releasedPath = await this.releaseRetainedHeadAwayFromPath(
        notes,
        noteHeads,
        userId,
        revision.noteId,
        normalizedPath,
      );
      const record: VaultNoteRecord = {
        key: vaultStorageKey(userId, normalizedPath),
        userId,
        path: normalizedPath,
        content: revision.markdown,
        noteId: revision.noteId,
        currentRevisionId: revision.revisionId,
        createdAt: target?.createdAt ?? timestamp,
        updatedAt: timestamp,
        deleted: false,
      };
      notes.put(record);
      syncNoteHeadRow(noteHeads, record);
      await this.putRevision(userId, revision, revisionCtx);
      await idbTransactionDone(tx);
      if (releasedPath) {
        await this.searchIndex.remove(userId, releasedPath);
      }
      if (searchRemoveFrom) {
        await this.searchIndex.remove(userId, searchRemoveFrom);
      }
      await syncSearchAfterMutation(
        this.searchIndex,
        userId,
        normalizedPath,
        revision.markdown,
        timestamp,
      );
      return "applied";
    }

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    this.assertSyncDestinationPathAllowed(tx, existing, revision, normalizedPath);
    const liveHead = await this.resolveLiveHeadInApplyTx(noteHeads, userId, revision.noteId);
    if (!liveParentsMatchRevision(liveHead, revision)) {
      return archiveOnParentConflict();
    }
    if (!existing || existing.deleted) {
      const releasedPath = await this.releaseRetainedHeadAwayFromPath(
        notes,
        noteHeads,
        userId,
        revision.noteId,
        normalizedPath,
      );
      const record: VaultNoteRecord = {
        key: vaultStorageKey(userId, normalizedPath),
        userId,
        path: normalizedPath,
        content: revision.markdown,
        noteId: revision.noteId,
        currentRevisionId: revision.revisionId,
        createdAt: timestamp,
        updatedAt: timestamp,
        deleted: false,
      };
      notes.put(record);
      syncNoteHeadRow(noteHeads, record);
      await this.putRevision(userId, revision, revisionCtx);
      await idbTransactionDone(tx);
      if (releasedPath) {
        await this.searchIndex.remove(userId, releasedPath);
      }
      await syncSearchAfterMutation(
        this.searchIndex,
        userId,
        normalizedPath,
        revision.markdown,
        timestamp,
      );
      return "applied";
    }

    const releasedPath = await this.releaseRetainedHeadAwayFromPath(
      notes,
      noteHeads,
      userId,
      revision.noteId,
      normalizedPath,
    );
    const updated: VaultNoteRecord = {
      ...existing,
      noteId: revision.noteId,
      content: revision.markdown,
      currentRevisionId: revision.revisionId,
      updatedAt: timestamp,
      deleted: false,
    };
    notes.put(updated);
    syncNoteHeadRow(noteHeads, updated);
    await this.putRevision(userId, revision, revisionCtx);
    await idbTransactionDone(tx);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await syncSearchAfterMutation(
      this.searchIndex,
      userId,
      normalizedPath,
      revision.markdown,
      timestamp,
    );
    return "applied";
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

  /**
   * Single IndexedDB readonly transaction: content + revision head metadata.
   * Avoids torn reads when a concurrent write commits between `read` and `getNoteHead`.
   */
  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    const record = await this.getRecord(userId, path);
    if (!record || record.deleted) return null;
    return {
      content: record.content,
      noteId: record.noteId,
      currentRevisionId: record.currentRevisionId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      path: record.path,
    };
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();

    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);

    if (existing && !existing.deleted) {
      const revision = createNoteRevision({
        noteId: existing.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      });
      const updated: VaultNoteRecord = {
        ...existing,
        content,
        currentRevisionId: revision.revisionId,
        updatedAt: now,
      };
      notes.put(updated);
      syncNoteHeadRow(noteHeads, updated);
      await this.putRevision(userId, revision, { notes, revisions });
      await idbTransactionDone(tx);
      await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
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
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);

    await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (!existing || existing.deleted) {
      await idbTransactionDone(tx);
      return;
    }

    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: normalizedPath,
      markdown: existing.content,
      operation: "delete",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
    });
    const tombstone: VaultNoteRecord = {
      ...existing,
      deleted: true,
      currentRevisionId: revision.revisionId,
      updatedAt: now,
    };
    notes.put(tombstone);
    syncNoteHeadRow(noteHeads, tombstone);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, normalizedPath);
  }

  /**
   * Atomic create-only: existence check + insert inside one readwrite transaction.
   * Never overwrites a live note at the canonical path.
   */
  async writeCreateOnly(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();

    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (existing && !existing.deleted) {
      await idbTransactionDone(tx);
      return "already_exists";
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
    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content,
      noteId: head.noteId,
      currentRevisionId: revision.revisionId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
    return "created";
  }

  async writeWithExpectedRevision(
    userId: string,
    filePath: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const now = Date.now();

    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    const live =
      existing && !existing.deleted ? existing.currentRevisionId : null;
    if (live !== expectedRevisionId) {
      await idbTransactionDone(tx);
      return "conflict";
    }

    if (existing && !existing.deleted) {
      const revision = createNoteRevision({
        noteId: existing.noteId,
        path: normalizedPath,
        markdown: content,
        operation: "update",
        parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      });
      const updated: VaultNoteRecord = {
        ...existing,
        content,
        currentRevisionId: revision.revisionId,
        updatedAt: now,
      };
      notes.put(updated);
      syncNoteHeadRow(noteHeads, updated);
      await this.putRevision(userId, revision, { notes, revisions });
      await idbTransactionDone(tx);
      await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
      return "written";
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
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
    return "written";
  }

  async deleteWithExpectedRevision(
    userId: string,
    filePath: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    const normalizedPath = normalizeVaultPath(filePath);
    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    const live =
      existing && !existing.deleted ? existing.currentRevisionId : null;
    if (live !== expectedRevisionId) {
      await idbTransactionDone(tx);
      return "conflict";
    }
    if (!existing || existing.deleted) {
      await idbTransactionDone(tx);
      return expectedRevisionId === null ? "deleted" : "conflict";
    }

    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: normalizedPath,
      markdown: existing.content,
      operation: "delete",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
    });
    const tombstone: VaultNoteRecord = {
      ...existing,
      deleted: true,
      currentRevisionId: revision.revisionId,
      updatedAt: now,
    };
    notes.put(tombstone);
    syncNoteHeadRow(noteHeads, tombstone);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, normalizedPath);
    return "deleted";
  }

  /**
   * Adoption rollback helper: when the live note is still exactly what a
   * create-only import wrote, remove head + all revision history in one txn
   * (no tombstone / delete revision left behind).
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
    const normalizedPath = normalizeVaultPath(filePath);
    const db = await this.openDatabase();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (
      !existing ||
      existing.deleted ||
      existing.noteId !== expected.noteId ||
      existing.currentRevisionId !== expected.revisionId ||
      existing.content !== expected.rawContent
    ) {
      // Idempotent success when the create-only note is already fully gone.
      if (!existing) {
        const leftover = await idbRequest<VaultRevisionRecord[]>(
          revisions.index("by_user_note").getAll([userId, expected.noteId]),
        );
        const headRow = await getNoteHeadRowFromStore(
          noteHeads,
          userId,
          expected.noteId,
        );
        if (leftover.length === 0 && !headRow) {
          await idbTransactionDone(tx);
          return "expunged";
        }
      }
      await idbTransactionDone(tx);
      return "conflict";
    }

    const history = await idbRequest<VaultRevisionRecord[]>(
      revisions.index("by_user_note").getAll([userId, expected.noteId]),
    );
    // Sync can archive a remote branch with storeOrphanRevision without
    // advancing the live head. Refuse to delete that other writer's history.
    if (
      history.length !== 1 ||
      history[0].revisionId !== expected.revisionId ||
      history[0].noteId !== expected.noteId ||
      history[0].markdown !== expected.rawContent
    ) {
      await idbTransactionDone(tx);
      return "conflict";
    }

    notes.delete(vaultStorageKey(userId, normalizedPath));
    noteHeads.delete(noteHeadRecordKey(userId, expected.noteId));
    revisions.delete(history[0].key);
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, normalizedPath);
    return "expunged";
  }

  async moveNoteCas(
    userId: string,
    fromPath: string,
    toPath: string,
    commit: EncryptedMoveCommit,
  ): Promise<MoveNoteCasResult> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, from);
    if (!existing || existing.deleted) {
      await idbTransactionDone(tx);
      return { ok: false, reason: "missing_source" };
    }
    if (existing.content !== commit.expectedSourceContent) {
      await idbTransactionDone(tx);
      return { ok: false, reason: "source_conflict" };
    }

    const targetOccupant = await this.getRecordFromStore(notes, userId, to);
    if (targetOccupant && !targetOccupant.deleted) {
      await idbTransactionDone(tx);
      return { ok: false, reason: "target_exists" };
    }

    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: commit.revisionMarkdown,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      meta: { fromPath: from },
    });
    notes.delete(vaultStorageKey(userId, from));
    const moved: VaultNoteRecord = {
      ...existing,
      key: vaultStorageKey(userId, to),
      path: to,
      content: commit.noteContent,
      currentRevisionId: revision.revisionId,
      updatedAt: now,
    };
    notes.put(moved);
    syncNoteHeadRow(noteHeads, moved);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, from);
    await syncSearchAfterMutation(this.searchIndex, userId, to, moved.content, now);
    return { ok: true, head: headFromRecord(moved) };
  }

  async moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const existing = await this.getRecordFromStore(notes, userId, from);
    if (!existing || existing.deleted) {
      await idbTransactionDone(tx);
      throw new Error(`Cannot move missing note: ${from}`);
    }

    const targetOccupant = await this.getRecordFromStore(notes, userId, to);
    if (targetOccupant && !targetOccupant.deleted) {
      await idbTransactionDone(tx);
      throw new Error(`Target path already exists: ${to}`);
    }

    const noteContent = overrides?.noteContent ?? existing.content;
    const revisionMarkdown = overrides?.revisionMarkdown ?? existing.content;
    const revision = createNoteRevision({
      noteId: existing.noteId,
      path: to,
      markdown: revisionMarkdown,
      operation: "move",
      parentRevisionIds: revisionParentIds(headFromRecord(existing)),
      meta: { fromPath: from },
    });
    notes.delete(vaultStorageKey(userId, from));
    const moved: VaultNoteRecord = {
      ...existing,
      key: vaultStorageKey(userId, to),
      path: to,
      content: noteContent,
      currentRevisionId: revision.revisionId,
      updatedAt: now,
    };
    notes.put(moved);
    syncNoteHeadRow(noteHeads, moved);
    await this.putRevision(userId, revision, { notes, revisions });
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, from);
    await syncSearchAfterMutation(this.searchIndex, userId, to, moved.content, now);
    return headFromRecord(moved);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const revision = await this.getRevision(userId, revisionId);
    if (!revision) {
      throw new Error(`Revision not found: ${revisionId}`);
    }
    return this.restoreRevisionSnapshot(userId, revision, revisionId);
  }

  /** Target vault path for a restore (readonly). */
  async previewRestoreTargetPath(userId: string, revision: NoteRevision): Promise<string> {
    const db = await this.openDatabase();
    const tx = db.transaction(
      [VAULT_IDB_STORE, VAULT_IDB_REVISIONS_STORE, VAULT_IDB_NOTE_HEADS_STORE],
      "readonly",
    );
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const historicalPath = normalizeVaultPath(revision.path);
    const appliedRow = await getNoteHeadRowFromStore(noteHeads, userId, revision.noteId);
    const appliedHead = appliedRow ? headFromRecord(appliedRow) : null;

    const historyRecords = await idbRequest<VaultRevisionRecord[]>(
      revisions.index("by_user_note").getAll([userId, revision.noteId]),
    );
    const history = historyRecords.map(
      ({ key: _key, userId: _userId, ...rev }) => rev,
    );
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, history);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    const targetPath = restoreDestinationPath(parentHead, revision.path);
    await idbTransactionDone(tx);
    return normalizeVaultPath(targetPath);
  }

  /** Restore using a revision snapshot. Used by encryption decorator. */
  async restoreRevisionSnapshotCas(
    userId: string,
    revision: NoteRevision,
    revisionId: string,
    commit: EncryptedRestoreCommit,
  ): Promise<RestoreSnapshotCasResult> {
    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const historicalPath = normalizeVaultPath(revision.path);
    const occupantAtHistorical = await this.getRecordFromStore(
      notes,
      userId,
      historicalPath,
    );

    const appliedRow = await getNoteHeadRowFromStore(noteHeads, userId, revision.noteId);
    const appliedHead = appliedRow ? headFromRecord(appliedRow) : null;

    const historyRecords = await idbRequest<VaultRevisionRecord[]>(
      revisions.index("by_user_note").getAll([userId, revision.noteId]),
    );
    const history = historyRecords.map(
      ({ key: _key, userId: _userId, ...rev }) => rev,
    );
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, history);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    const targetPath = restoreDestinationPath(parentHead, revision.path);
    const normalizedPath = normalizeVaultPath(targetPath);

    const expectedTarget = normalizeVaultPath(commit.expectedTargetPath);
    const expectedAad = normalizeVaultPath(commit.aadPath);
    if (expectedTarget !== normalizedPath || expectedAad !== normalizedPath) {
      await idbTransactionDone(tx);
      return {
        ok: false,
        reason: "target_mismatch",
        actualTargetPath: normalizedPath,
      };
    }

    const occupantAtTarget =
      normalizedPath === historicalPath
        ? occupantAtHistorical
        : await this.getRecordFromStore(notes, userId, normalizedPath);

    const occupantNoteId = (path: string) => {
      const record =
        path === historicalPath
          ? occupantAtHistorical
          : path === normalizedPath
            ? occupantAtTarget
            : undefined;
      return record?.deleted ? undefined : record?.noteId;
    };

    try {
      assertRestorePathsAvailable(revision.noteId, [historicalPath, normalizedPath], occupantNoteId);
    } catch (error) {
      abortIdbTransaction(
        tx,
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    const restoreEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: commit.revisionMarkdown,
      operation: "update",
      parentRevisionIds: revisionParentIds(parentHead),
      meta: { restoredFromRevisionId: revisionId },
    });

    const releasedPath = await this.releaseRetainedHeadAwayFromPath(
      notes,
      noteHeads,
      userId,
      revision.noteId,
      normalizedPath,
    );
    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content: commit.noteContent,
      noteId: revision.noteId,
      currentRevisionId: restoreEntry.revisionId,
      createdAt: parentHead?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, restoreEntry, { notes, revisions });
    await idbTransactionDone(tx);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, commit.noteContent, now);
    return { ok: true, head: headFromRecord(record) };
  }

  async restoreRevisionSnapshot(
    userId: string,
    revision: NoteRevision,
    revisionId = revision.revisionId,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ): Promise<NoteHead> {
    const content = overrides?.noteContent ?? resolveRestoreContent(revision);
    const revisionMarkdown = overrides?.revisionMarkdown ?? content;

    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const historicalPath = normalizeVaultPath(revision.path);
    const occupantAtHistorical = await this.getRecordFromStore(
      notes,
      userId,
      historicalPath,
    );

    const appliedRow = await getNoteHeadRowFromStore(noteHeads, userId, revision.noteId);
    const appliedHead = appliedRow ? headFromRecord(appliedRow) : null;

    const historyRecords = await idbRequest<VaultRevisionRecord[]>(
      revisions.index("by_user_note").getAll([userId, revision.noteId]),
    );
    const history = historyRecords.map(
      ({ key: _key, userId: _userId, ...rev }) => rev,
    );
    const historicalHead = headFromRevisionGraph(userId, revision.noteId, history);
    const parentHead = resolveParentHeadForRestore(appliedHead, historicalHead);
    const targetPath = restoreDestinationPath(parentHead, revision.path);
    const normalizedPath = normalizeVaultPath(targetPath);

    const occupantAtTarget =
      normalizedPath === historicalPath
        ? occupantAtHistorical
        : await this.getRecordFromStore(notes, userId, normalizedPath);

    const occupantNoteId = (path: string) => {
      const record =
        path === historicalPath
          ? occupantAtHistorical
          : path === normalizedPath
            ? occupantAtTarget
            : undefined;
      return record?.deleted ? undefined : record?.noteId;
    };

    try {
      assertRestorePathsAvailable(revision.noteId, [historicalPath, normalizedPath], occupantNoteId);
    } catch (error) {
      abortIdbTransaction(
        tx,
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    const restoreEntry = createNoteRevision({
      noteId: revision.noteId,
      path: normalizedPath,
      markdown: revisionMarkdown,
      operation: "update",
      parentRevisionIds: revisionParentIds(parentHead),
      meta: { restoredFromRevisionId: revisionId },
    });

    const releasedPath = await this.releaseRetainedHeadAwayFromPath(
      notes,
      noteHeads,
      userId,
      revision.noteId,
      normalizedPath,
    );
    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content,
      noteId: revision.noteId,
      currentRevisionId: restoreEntry.revisionId,
      createdAt: parentHead?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, restoreEntry, { notes, revisions });
    await idbTransactionDone(tx);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    const skipSearch =
      overrides != null && isEncryptedNoteEnvelope(overrides.noteContent);
    if (!skipSearch) {
      await syncSearchAfterMutation(this.searchIndex, userId, normalizedPath, content, now);
    }
    return headFromRecord(record);
  }

  async commitMergeRevision(
    userId: string,
    commit: import("./revision-cas").MergeRevisionCommit,
  ): Promise<NoteHead> {
    const normalizedPath = normalizeVaultPath(commit.path);
    const db = await this.openDatabase();
    const now = Date.now();
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const revisionCtx = { notes, revisions };

    const occupant = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (occupant && occupant.noteId !== commit.noteId && !occupant.deleted) {
      abortIdbTransaction(tx, new Error(`merge_path_occupied:${normalizedPath}`));
    }

    const mergeEntry = createNoteRevision({
      noteId: commit.noteId,
      path: normalizedPath,
      markdown: commit.revisionMarkdown,
      operation: "merge",
      parentRevisionIds: [...commit.parentRevisionIds],
      meta: commit.meta,
    });

    const releasedPath = await this.releaseRetainedHeadAwayFromPath(
      notes,
      noteHeads,
      userId,
      commit.noteId,
      normalizedPath,
    );

    const appliedRow = await getNoteHeadRowFromStore(noteHeads, userId, commit.noteId);
    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content: commit.noteContent,
      noteId: commit.noteId,
      currentRevisionId: mergeEntry.revisionId,
      createdAt: appliedRow?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    notes.put(record);
    syncNoteHeadRow(noteHeads, record);
    await this.putRevision(userId, mergeEntry, revisionCtx);
    await idbTransactionDone(tx);
    if (releasedPath) {
      await this.searchIndex.remove(userId, releasedPath);
    }
    const skipSearch = isEncryptedNoteEnvelope(commit.noteContent);
    if (!skipSearch) {
      await syncSearchAfterMutation(
        this.searchIndex,
        userId,
        normalizedPath,
        commit.noteContent,
        now,
      );
    }
    return headFromRecord(record);
  }

  /** Raw revision rows for key rotation (ciphertext when encryption is enabled). */
  async listAllRevisionsForUser(userId: string): Promise<NoteRevision[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readonly");
    const records = await idbRequest<VaultRevisionRecord[]>(
      tx.objectStore(VAULT_IDB_REVISIONS_STORE).index("by_user").getAll(userId),
    );
    await idbTransactionDone(tx);
    return records.map(({ key: _key, userId: _userId, ...revision }) => revision);
  }

  async patchRevisionMarkdown(
    userId: string,
    revisionId: string,
    markdown: string,
  ): Promise<"written" | "missing"> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const record = await idbRequest<VaultRevisionRecord | undefined>(
      store.get(revisionRecordKey(userId, revisionId)),
    );
    if (!record) {
      await idbTransactionDone(tx);
      return "missing";
    }
    store.put({ ...record, markdown });
    await idbTransactionDone(tx);
    return "written";
  }

  async compareAndSetNoteContent(
    userId: string,
    filePath: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_NOTE_HEADS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (!existing) {
      await idbTransactionDone(tx);
      return "missing";
    }
    if (existing.deleted) {
      await idbTransactionDone(tx);
      return "deleted";
    }
    if (existing.content !== expectedContent) {
      await idbTransactionDone(tx);
      return "conflict";
    }
    const updated = { ...existing, content: nextContent };
    notes.put(updated);
    syncNoteHeadRow(noteHeads, updated);
    await idbTransactionDone(tx);
    return "written";
  }

  async compareAndSetRevisionMarkdown(
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ): Promise<"written" | "conflict" | "deleted" | "missing"> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_REVISIONS_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_REVISIONS_STORE);
    const record = await idbRequest<VaultRevisionRecord | undefined>(
      store.get(revisionRecordKey(userId, revisionId)),
    );
    if (!record) {
      await idbTransactionDone(tx);
      return "missing";
    }
    if (record.markdown !== expectedMarkdown) {
      await idbTransactionDone(tx);
      return "conflict";
    }
    store.put({ ...record, markdown: nextMarkdown });
    await idbTransactionDone(tx);
    return "written";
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
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(path);
    const tx = db.transaction([...VAULT_CORE_MUTATION_STORES], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const revisions = tx.objectStore(VAULT_IDB_REVISIONS_STORE);

    const revRecord = await idbRequest<VaultRevisionRecord | undefined>(
      revisions.get(revisionRecordKey(userId, revisionId)),
    );
    if (!revRecord) {
      await idbTransactionDone(tx);
      return { status: "missing" };
    }
    if (revRecord.markdown !== expectedContent) {
      await idbTransactionDone(tx);
      return { status: "conflict", revision: "conflict" };
    }

    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (!existing) {
      await idbTransactionDone(tx);
      return { status: "missing" };
    }
    if (existing.deleted) {
      await idbTransactionDone(tx);
      return { status: "deleted" };
    }
    if (existing.content !== expectedContent) {
      await idbTransactionDone(tx);
      return { status: "conflict", note: "conflict" };
    }

    revisions.put({ ...revRecord, markdown: nextContent });
    const updated = { ...existing, content: nextContent };
    notes.put(updated);
    syncNoteHeadRow(noteHeads, updated);
    await idbTransactionDone(tx);
    return { status: "written" };
  }

  async patchNoteContentAtPath(
    userId: string,
    path: string,
    content: string,
  ): Promise<"written" | "missing"> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(path);
    const tx = db.transaction([VAULT_IDB_STORE, VAULT_IDB_NOTE_HEADS_STORE], "readwrite");
    const notes = tx.objectStore(VAULT_IDB_STORE);
    const noteHeads = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
    const existing = await this.getRecordFromStore(notes, userId, normalizedPath);
    if (!existing || existing.deleted) {
      await idbTransactionDone(tx);
      return "missing";
    }
    const updated = { ...existing, content };
    notes.put(updated);
    syncNoteHeadRow(noteHeads, updated);
    await idbTransactionDone(tx);
    return "written";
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