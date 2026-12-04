import { createNoteRevision, newNoteId } from "./note-revision-engine";

type LegacyNoteRow = {
  userId: string;
  path: string;
  content: string;
  updatedAt: number;
  noteId?: string;
  currentRevisionId?: string | null;
  createdAt?: number;
};

/** Reserved for PR 15 (#65) local search index — created defensively if missing. */
export const VAULT_SEARCH_IDB_STORE = "search_docs";

export const VAULT_IDB_REVISIONS_STORE = "revisions";

export function revisionRecordKey(userId: string, revisionId: string): string {
  return `${userId}\0rev\0${revisionId}`;
}

export function ensureVaultNotesStore(
  db: IDBDatabase,
  transaction: IDBTransaction | null,
): void {
  if (!db.objectStoreNames.contains("notes")) {
    const store = db.createObjectStore("notes", { keyPath: "key" });
    store.createIndex("by_user", "userId", { unique: false });
    store.createIndex("by_user_updated", ["userId", "updatedAt"], { unique: false });
    store.createIndex("by_user_note_id", ["userId", "noteId"], { unique: true });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore("notes");
  if (!store.indexNames.contains("by_user")) {
    store.createIndex("by_user", "userId", { unique: false });
  }
  if (!store.indexNames.contains("by_user_updated")) {
    store.createIndex("by_user_updated", ["userId", "updatedAt"], { unique: false });
  }
  if (!store.indexNames.contains("by_user_note_id")) {
    store.createIndex("by_user_note_id", ["userId", "noteId"], { unique: true });
  }
}

/** Idempotent — safe when PR 15 (#65) already created `search_docs` at IDB v2. */
export function ensureSearchDocsStore(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) {
    const store = db.createObjectStore(VAULT_SEARCH_IDB_STORE, { keyPath: "key" });
    store.createIndex("by_user", "userId", { unique: false });
  }
}

export function ensureRevisionsStore(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) {
    const revStore = db.createObjectStore(VAULT_IDB_REVISIONS_STORE, { keyPath: "key" });
    revStore.createIndex("by_user", "userId", { unique: false });
    revStore.createIndex("by_user_note", ["userId", "noteId"], { unique: false });
    revStore.createIndex("by_revision_id", "revisionId", { unique: true });
  }
}

/** Backfill immutable note ids + seed create revisions (PR 06), keyed on pre-v3 databases. */
export function backfillNoteIdentityFromLegacyNotes(
  transaction: IDBTransaction,
): void {
  if (!transaction.db.objectStoreNames.contains("notes")) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) return;

  const noteStore = transaction.objectStore("notes");
  const revisionStore = transaction.objectStore(VAULT_IDB_REVISIONS_STORE);
  const cursorReq = noteStore.openCursor();

  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    const legacy = cursor.value as LegacyNoteRow;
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