import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { buildSearchDocument } from "@/lib/vault/retrieval/search-document";
import { createNoteRevision, newNoteId } from "./note-revision-engine";
import { vaultStorageKey } from "./storage-keys";

type LegacyNoteRow = {
  userId: string;
  path: string;
  content: string;
  updatedAt: number;
  noteId?: string;
  currentRevisionId?: string | null;
  createdAt?: number;
  deleted?: boolean;
};

/** Reserved for PR 15 (#65) local search index — created defensively if missing. */
export const VAULT_SEARCH_IDB_STORE = "search_docs";

export const VAULT_IDB_REVISIONS_STORE = "revisions";

export const VAULT_IDB_META_STORE = "meta";

export const VAULT_IDB_NAME = "agentmem-vault";

export const VAULT_IDB_SYNC_OUTBOX_STORE = "sync_outbox";

export const VAULT_IDB_SYNC_PUBLISHED_STORE = "sync_published";

export const VAULT_IDB_SYNC_CURSORS_STORE = "sync_cursors";

/** v4 = search + meta (PR 15); v5 = purge ciphertext from search (PR 08); v6 = sync outbox (PR 09); v7 = per-relay published ledger; v8 = per-noteId applied heads; v9 = per-relay sync cursors (PR 10). */
export const VAULT_IDB_VERSION = 9;

export const VAULT_IDB_STORE = "notes";

/** Applied head/tombstone per note id (independent of path-keyed materialized rows). */
export const VAULT_IDB_NOTE_HEADS_STORE = "note_heads";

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

export function revisionRecordKey(userId: string, revisionId: string): string {
  return `${userId}\0rev\0${revisionId}`;
}

export function noteHeadRecordKey(userId: string, noteId: string): string {
  return `${userId}\0note_head\0${noteId}`;
}

export type NoteHeadRow = {
  key: string;
  userId: string;
  noteId: string;
  path: string;
  content: string;
  currentRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
};

export function noteHeadRowFromNoteRow(
  record: NoteHeadRow & { key?: string },
): NoteHeadRow {
  return {
    ...record,
    key: noteHeadRecordKey(record.userId, record.noteId),
  };
}

export function ensureNoteHeadsStore(
  db: IDBDatabase,
  transaction: IDBTransaction | null,
): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_NOTE_HEADS_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_NOTE_HEADS_STORE, { keyPath: "key" });
    store.createIndex("by_user", "userId", { unique: false });
    store.createIndex("by_user_note_id", ["userId", "noteId"], { unique: true });
    return;
  }
  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
  ensureIndex(store, "by_user_note_id", ["userId", "noteId"], { unique: true });
}

export function backfillNoteHeadsFromNotes(transaction: IDBTransaction): void {
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_STORE)) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_NOTE_HEADS_STORE)) return;
  const notes = transaction.objectStore(VAULT_IDB_STORE);
  const heads = transaction.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
  const cursorReq = notes.openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    const note = cursor.value as NoteHeadRow;
    if (note.noteId) {
      heads.put(noteHeadRowFromNoteRow(note));
    }
    cursor.continue();
  };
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
export function ensureSearchDocsStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) {
    const store = db.createObjectStore(VAULT_SEARCH_IDB_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_SEARCH_IDB_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
}

export function ensureSyncOutboxStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_SYNC_OUTBOX_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_SYNC_OUTBOX_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    ensureIndex(store, "by_user_status", ["userId", "status"], { unique: false });
    ensureIndex(store, "by_revision_id", "revisionId", { unique: true });
    return;
  }
  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
  ensureIndex(store, "by_user_status", ["userId", "status"], { unique: false });
  ensureIndex(store, "by_revision_id", "revisionId", { unique: true });
}

export function ensureSyncCursorsStore(db: IDBDatabase, transaction?: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_SYNC_CURSORS_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_SYNC_CURSORS_STORE, { keyPath: "key" });
    store.createIndex("by_user_vault", ["userId", "vaultId"], { unique: false });
    store.createIndex("by_user_vault_relay", ["userId", "vaultId", "relayUrl"], {
      unique: true,
    });
    return;
  }
  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_SYNC_CURSORS_STORE);
  ensureIndex(store, "by_user_vault", ["userId", "vaultId"], { unique: false });
  if (!store.indexNames.contains("by_user_vault_relay")) {
    store.createIndex("by_user_vault_relay", ["userId", "vaultId", "relayUrl"], {
      unique: true,
    });
  }
}

export function ensureSyncPublishedStore(db: IDBDatabase, transaction?: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_SYNC_PUBLISHED_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_SYNC_PUBLISHED_STORE, { keyPath: "key" });
    store.createIndex("by_event_id", "nostrEventId", { unique: false });
    store.createIndex("by_user_revision_relay", ["userId", "revisionId", "relayUrl"], {
      unique: true,
    });
    return;
  }
  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE);
  if (store.indexNames.contains("by_event_id")) {
    store.deleteIndex("by_event_id");
  }
  if (!store.indexNames.contains("by_event_id")) {
    store.createIndex("by_event_id", "nostrEventId", { unique: false });
  }
  if (!store.indexNames.contains("by_user_revision_relay")) {
    store.createIndex("by_user_revision_relay", ["userId", "revisionId", "relayUrl"], {
      unique: true,
    });
  }
}

/** Split legacy per-revision published rows into per-relay records using outbox relayAcks. */
export function migratePublishedLedgerToPerRelay(transaction: IDBTransaction): void {
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_SYNC_PUBLISHED_STORE)) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_SYNC_OUTBOX_STORE)) return;
  const published = transaction.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE);
  const outbox = transaction.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE);
  const legacyReq = published.openCursor();
  legacyReq.onsuccess = () => {
    const cursor = legacyReq.result;
    if (!cursor) return;
    const row = cursor.value as {
      key: string;
      userId: string;
      revisionId: string;
      relayUrl?: string;
      nostrEventId: string;
      publishedAt: number;
    };
    if (row.relayUrl) {
      cursor.continue();
      return;
    }
    const outboxReq = outbox.get(
      `${row.userId}\0outbox\0${row.revisionId}`,
    ) as IDBRequest<{ relayAcks?: Record<string, string>; nostrEventId?: string } | undefined>;
    outboxReq.onsuccess = () => {
      const entry = outboxReq.result;
      const eventId = entry?.nostrEventId ?? row.nostrEventId;
      const acks = entry?.relayAcks ?? {};
      const okRelays = Object.entries(acks)
        .filter(([, state]) => state === "ok")
        .map(([url]) => url);
      cursor.delete();
      for (const relayUrl of okRelays) {
        published.put({
          key: `${row.userId}\0published\0${row.revisionId}\0${relayUrl}`,
          userId: row.userId,
          revisionId: row.revisionId,
          relayUrl,
          nostrEventId: eventId,
          publishedAt: row.publishedAt,
        });
      }
      cursor.continue();
    };
    outboxReq.onerror = () => {
      cursor.delete();
      cursor.continue();
    };
  };
}

export function ensureMetaStore(db: IDBDatabase, transaction: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(VAULT_IDB_META_STORE)) {
    const store = db.createObjectStore(VAULT_IDB_META_STORE, { keyPath: "key" });
    ensureIndex(store, "by_user", "userId", { unique: false });
    return;
  }

  if (!transaction) return;
  const store = transaction.objectStore(VAULT_IDB_META_STORE);
  ensureIndex(store, "by_user", "userId", { unique: false });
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
  options?: { onComplete?: () => void },
): void {
  if (!transaction.db.objectStoreNames.contains("notes")) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) return;

  const noteStore = transaction.objectStore("notes");
  const revisionStore = transaction.objectStore(VAULT_IDB_REVISIONS_STORE);
  const cursorReq = noteStore.openCursor();

  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) {
      options?.onComplete?.();
      return;
    }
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
      if (transaction.db.objectStoreNames.contains(VAULT_IDB_NOTE_HEADS_STORE)) {
        const heads = transaction.objectStore(VAULT_IDB_NOTE_HEADS_STORE);
        heads.put(
          noteHeadRowFromNoteRow({
            key: vaultStorageKey(legacy.userId, legacy.path),
            userId: legacy.userId,
            noteId,
            path: legacy.path,
            content: legacy.content,
            currentRevisionId: revision.revisionId,
            createdAt: now,
            updatedAt: now,
            deleted: legacy.deleted,
          }),
        );
      }
    }
    cursor.continue();
  };
}

/** Seed `search_docs` from markdown notes (idempotent puts by storage key). */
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
      const note = cursor.value as LegacyNoteRow;
      if (note.deleted) {
        cursor.continue();
        return;
      }
      if (!note.path?.endsWith(".md")) {
        cursor.continue();
        return;
      }
      if (isEncryptedNoteEnvelope(note.content)) {
        searchStore.delete(vaultStorageKey(note.userId, note.path));
        cursor.continue();
        return;
      }
      const doc = buildSearchDocument(note.userId, note.path, note.content, {
        updatedAt: note.updatedAt ?? Date.now(),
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

/** Single upgrade entry for every prior IDB version (0, 1, 2, v3 without search stores). */
export function runVaultIdbUpgrade(
  db: IDBDatabase,
  transaction: IDBTransaction | null,
  oldVersion: number,
): void {
  ensureVaultNotesStore(db, transaction);
  ensureNoteHeadsStore(db, transaction);
  ensureRevisionsStore(db);
  const scheduleHeadBackfill =
    oldVersion < 8 && transaction
      ? () => backfillNoteHeadsFromNotes(transaction)
      : null;
  if (oldVersion > 0 && oldVersion < 3 && transaction) {
    backfillNoteIdentityFromLegacyNotes(transaction, {
      onComplete: scheduleHeadBackfill ?? undefined,
    });
  } else if (scheduleHeadBackfill) {
    scheduleHeadBackfill();
  }
  ensureSearchDocsStore(db, transaction);
  ensureMetaStore(db, transaction);
  ensureSyncOutboxStore(db, transaction);
  ensureSyncPublishedStore(db, transaction);
  ensureSyncCursorsStore(db, transaction);
  if (!transaction || oldVersion === 0) {
    return;
  }
  if (oldVersion < 7) {
    migratePublishedLedgerToPerRelay(transaction);
  }
  if (oldVersion < 4) {
    backfillSearchDocsFromNotes(transaction);
    return;
  }
  if (oldVersion < 5) {
    purgeEncryptedSearchDocs(transaction);
  }
}

/** Remove search rows that were derived from ciphertext note bodies. */
export function purgeEncryptedSearchDocs(transaction: IDBTransaction): void {
  if (!transaction.db.objectStoreNames.contains(VAULT_IDB_STORE)) return;
  if (!transaction.db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) return;

  const noteStore = transaction.objectStore(VAULT_IDB_STORE);
  const searchStore = transaction.objectStore(VAULT_SEARCH_IDB_STORE);
  const cursorReq = noteStore.openCursor();

  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor) return;
    const note = cursor.value as LegacyNoteRow;
    if (!note.deleted && note.path && isEncryptedNoteEnvelope(note.content)) {
      searchStore.delete(vaultStorageKey(note.userId, note.path));
    }
    cursor.continue();
  };
}