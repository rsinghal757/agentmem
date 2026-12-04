import { buildSearchDocument } from "@/lib/vault/retrieval/search-document";
import { VAULT_SEARCH_IDB_STORE } from "@/lib/vault/retrieval/indexeddb-search-index";
import { vaultStorageKey } from "./storage-keys";

export const VAULT_IDB_NAME = "agentmem-vault";
export const VAULT_IDB_VERSION = 2;
export const VAULT_IDB_STORE = "notes";
/** Reserved for PR 06 revision history — created defensively when missing. */
export const VAULT_IDB_REVISIONS_STORE = "revisions";
export const VAULT_IDB_META_STORE = "meta";

interface VaultNoteRecordLike {
  key: string;
  userId: string;
  path: string;
  content: string;
  updatedAt: number;
}

function ensureIndex(
  store: IDBObjectStore,
  name: string,
  keyPath: string | string[],
  options?: IDBIndexParameters,
): void {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, options);
  }
}

/** Create the notes object store and indexes when absent. */
export function ensureNotesObjectStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    ensureIndex(store, "by_user_updated", ["userId", "updatedAt"], { unique: false });
    ensureIndex(store, "by_user_note_id", ["userId", "noteId"], { unique: true });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
  ensureIndex(store, "by_user_updated", ["userId", "updatedAt"], { unique: false });
  ensureIndex(store, "by_user_note_id", ["userId", "noteId"], { unique: true });
}

/** Create the revisions store when absent (PR 06). Index creation only if missing. */
export function ensureRevisionsObjectStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_REVISIONS_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    ensureIndex(store, "by_user_note", ["userId", "noteId"], { unique: false });
    ensureIndex(store, "by_revision_id", "revisionId", { unique: true });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_REVISIONS_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
  ensureIndex(store, "by_user_note", ["userId", "noteId"], { unique: false });
  ensureIndex(store, "by_revision_id", "revisionId", { unique: true });
}

export function ensureSearchDocsObjectStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) {
    const store = db.createObjectStore(VAULT_SEARCH_IDB_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_SEARCH_IDB_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
}

/** Seed `search_docs` from legacy v1 notes during upgrade. */
export function backfillSearchDocsFromNotes(
  transaction: IDBTransaction,
  onError?: (error: unknown) => void,
): void {
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_STORE)) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) return;

  const noteStore = transaction.objectStore(VAULT_IDB_STORE);
  const searchStore = transaction.objectStore(VAULT_SEARCH_IDB_STORE);
  const cursorReq = noteStore.openCursor();

  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    try {
      const note = cursor.value as VaultNoteRecordLike;
      if (!note.path?.endsWith(".md")) {
        cursor.continue();
        return;
      }
      const doc = buildSearchDocument(note.userId, note.path, note.content, {
        updatedAt: note.updatedAt,
        embeddingsEnabled: false,
      });
      if (doc) {
        searchStore.put({
          ...doc,
          key: vaultStorageKey(note.userId, note.path),
        });
      }
      cursor.continue();
    } catch (error) {
      onError?.(error);
      cursor.continue();
    }
  };

  cursorReq.onerror = () => {
    onError?.(cursorReq.error ?? new Error("search index backfill cursor failed"));
  };
}

export function ensureMetaObjectStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_META_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_META_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_META_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
}

export function runVaultIdbUpgrade(
  db: IDBDatabase,
  transaction: IDBTransaction | null,
  oldVersion: number,
): void {
  ensureNotesObjectStore(db, transaction);
  ensureRevisionsObjectStore(db, transaction);
  ensureSearchDocsObjectStore(db, transaction);
  ensureMetaObjectStore(db, transaction);

  if (oldVersion < 2 && transaction) {
    backfillSearchDocsFromNotes(transaction);
  }
}