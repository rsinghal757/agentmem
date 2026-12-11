import { describe, expect, test, beforeEach } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  runVaultIdbUpgrade,
  VAULT_IDB_NAME,
  VAULT_IDB_META_STORE,
  VAULT_IDB_REVISIONS_STORE,
  VAULT_IDB_STORE,
  VAULT_IDB_VERSION,
} from "./idb-schema";
import {
  VAULT_IDB_NOTE_HEADS_STORE,
  VAULT_IDB_SYNC_OUTBOX_STORE,
  VAULT_IDB_SYNC_PUBLISHED_STORE,
  noteHeadRecordKey,
} from "./indexeddb-vault-schema";
import { VAULT_SEARCH_IDB_STORE } from "@/lib/vault/retrieval/indexeddb-search-index";

const TEST_DB = `${VAULT_IDB_NAME}-schema-test`;

describe("vault IndexedDB schema upgrade", () => {
  beforeEach(async () => {
    await deleteDb(TEST_DB);
  });

  test("fresh install creates notes, revisions, and search stores with indexes", async () => {
    const db = await openDb(TEST_DB, VAULT_IDB_VERSION, 0);
    expect(db.objectStoreNames.contains(VAULT_IDB_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_META_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_SYNC_OUTBOX_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_SYNC_PUBLISHED_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_NOTE_HEADS_STORE)).toBe(true);

    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const store = tx.objectStore(VAULT_IDB_STORE);
    expect(store.indexNames.contains("by_user")).toBe(true);
    expect(store.indexNames.contains("by_user_updated")).toBe(true);
    expect(store.indexNames.contains("by_user_note_id")).toBe(true);
    db.close();
  });

  test("v1 to v2 upgrade backfills search docs from existing notes", async () => {
    const v1 = await openDb(TEST_DB, 1, 0, (db) => {
      if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
        db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
      }
    });

    await putNote(v1, {
      key: "user\0legacy.md",
      userId: "user",
      path: "legacy.md",
      content: "---\ntitle: Legacy\n---\n\nBody text.",
      updatedAt: 1,
    });
    v1.close();

    const v4 = await openDb(TEST_DB, VAULT_IDB_VERSION, 1);
    const docs = await getAllSearchDocs(v4);
    expect(docs.length).toBe(1);
    expect(docs[0]?.path).toBe("legacy.md");
    v4.close();
  });

  test("v3 without search stores upgrades to v4 and backfills search_docs", async () => {
    const v3 = await openDb(TEST_DB, 3, 0, (db) => {
      if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
        const notes = db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
        notes.createIndex("by_user", "userId", { unique: false });
        notes.createIndex("by_user_updated", ["userId", "updatedAt"], { unique: false });
        notes.createIndex("by_user_note_id", ["userId", "noteId"], { unique: true });
      }
      if (!db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)) {
        db.createObjectStore(VAULT_IDB_REVISIONS_STORE, { keyPath: "key" });
      }
    });

    await putNote(v3, {
      key: "user\0pr66.md",
      userId: "user",
      path: "pr66.md",
      content: "---\ntitle: PR66\n---\n\nIndexed without search store.",
      noteId: "note-id",
      currentRevisionId: "rev-id",
      createdAt: 1,
      updatedAt: 2,
    });
    v3.close();

    const upgraded = await openDb(TEST_DB, VAULT_IDB_VERSION, 3);
    expect(upgraded.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)).toBe(true);
    expect(upgraded.objectStoreNames.contains(VAULT_IDB_META_STORE)).toBe(true);
    const docs = await getAllSearchDocs(upgraded);
    expect(docs.length).toBe(1);
    expect(docs[0]?.path).toBe("pr66.md");
    upgraded.close();
  });

  test("v6 legacy published rows split into per-relay ledger on v7 upgrade", async () => {
    const userId = "ledger-user";
    const revisionId = "rev-ledger-1";
    const relayA = "wss://relay-a.example";
    const relayB = "wss://relay-b.example";
    const nostrEventId = "event-abc";

    const atV6 = await openDb(TEST_DB, 6, 0);
    atV6.close();
    await putSyncOutboxRow(TEST_DB, {
      key: `${userId}\0outbox\0${revisionId}`,
      userId,
      revisionId,
      vaultId: "vault-1",
      status: "published",
      attemptCount: 1,
      nextAttemptAt: 0,
      createdAt: 1,
      updatedAt: 2,
      nostrEventId,
      relayAcks: { [relayA]: "ok", [relayB]: "failed" },
    });
    await putSyncPublishedRow(TEST_DB, {
      key: `${userId}\0published\0${revisionId}`,
      userId,
      revisionId,
      nostrEventId,
      publishedAt: 2,
    });

    const v7 = await openDb(TEST_DB, VAULT_IDB_VERSION, 6);
    const published = await getAllPublished(v7);
    expect(published.length).toBe(1);
    expect(published[0]?.relayUrl).toBe(relayA);
    expect(published[0]?.nostrEventId).toBe(nostrEventId);
    expect(
      published.some((row) => row.relayUrl === relayB),
    ).toBe(false);

    const publishedStore = v7
      .transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readonly")
      .objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE);
    const byEvent = publishedStore.index("by_event_id");
    expect(byEvent.unique).toBe(false);
    v7.close();
  });

  test("v8 upgrade adds sync_cursors store", async () => {
    const atV8 = await openDb(TEST_DB, 8, 0);
    atV8.close();
    const v9 = await openDb(TEST_DB, VAULT_IDB_VERSION, 8);
    expect(v9.objectStoreNames.contains("sync_cursors")).toBe(true);
    v9.close();
  });

  test("v7 notes without note_heads backfill applied heads on v8 upgrade", async () => {
    const userId = "head-backfill";
    const noteId = "note-v8";
    const atV7 = await openDb(TEST_DB, 7, 0);
    atV7.close();
    await putNoteOnDb(TEST_DB, {
      key: `${userId}\0slot.md`,
      userId,
      path: "slot.md",
      content: "tombstone",
      noteId,
      currentRevisionId: "rev-del",
      createdAt: 1,
      updatedAt: 2,
      deleted: true,
    });

    const v8 = await openDb(TEST_DB, VAULT_IDB_VERSION, 7);
    expect(v8.objectStoreNames.contains(VAULT_IDB_NOTE_HEADS_STORE)).toBe(true);
    const head = await getNoteHeadRow(v8, userId, noteId);
    expect(head?.deleted).toBe(true);
    expect(head?.currentRevisionId).toBe("rev-del");
    v8.close();
  });

  test("v1 legacy notes get note_heads with noteId after full upgrade", async () => {
    const dbName = `${TEST_DB}-v1-heads`;
    await deleteDb(dbName);
    const userId = "v1-legacy-user";
    const v1 = await openDb(dbName, 1, 0, (db) => {
      if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
        db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
      }
    });
    await putNote(v1, {
      key: `${userId}\0legacy-v1.md`,
      userId,
      path: "legacy-v1.md",
      content: "No id on v1 row",
      updatedAt: 10,
    });
    v1.close();

    const upgraded = await openDb(dbName, VAULT_IDB_VERSION, 1);
    const heads = await getAllNoteHeadRows(upgraded);
    expect(heads.length).toBeGreaterThan(0);
    expect(heads.every((row) => typeof row.noteId === "string" && row.noteId.length > 0)).toBe(
      true,
    );
    const noteId = heads[0]!.noteId;
    const byId = await getNoteHeadRow(upgraded, userId, noteId);
    expect(heads[0]?.path).toBe("legacy-v1.md");
    expect(byId).toBeDefined();
    upgraded.close();
    await deleteDb(dbName);
  });

  test("v2 legacy notes get note_heads with noteId after full upgrade", async () => {
    const dbName = `${TEST_DB}-v2-heads`;
    await deleteDb(dbName);
    const userId = "v2-legacy-user";
    const v2 = await openDb(dbName, 2, 0, (db) => {
      if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
        const notes = db.createObjectStore(VAULT_IDB_STORE, { keyPath: "key" });
        notes.createIndex("by_user", "userId", { unique: false });
      }
    });
    await putNote(v2, {
      key: `${userId}\0legacy-v2.md`,
      userId,
      path: "legacy-v2.md",
      content: "No id on v2 row",
      updatedAt: 11,
    });
    v2.close();

    const upgraded = await openDb(dbName, VAULT_IDB_VERSION, 2);
    const heads = await getAllNoteHeadRows(upgraded);
    expect(heads.length).toBe(1);
    expect(heads[0]?.noteId).toBeDefined();
    expect(await getNoteHeadRow(upgraded, userId, heads[0]!.noteId)).toBeDefined();
    upgraded.close();
    await deleteDb(dbName);
  });
});

function openDb(
  name: string,
  version: number,
  _ignoredOldVersion: number,
  legacySetup?: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (legacySetup && event.oldVersion === 0 && version !== VAULT_IDB_VERSION) {
        legacySetup(db);
        return;
      }
      runVaultIdbUpgrade(db, request.transaction, event.oldVersion);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function putNote(db: IDBDatabase, record: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_IDB_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllSearchDocs(db: IDBDatabase): Promise<{ path: string }[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readonly");
    const request = tx.objectStore(VAULT_SEARCH_IDB_STORE).getAll();
    request.onsuccess = () => resolve(request.result as { path: string }[]);
    request.onerror = () => reject(request.error);
  });
}

async function putSyncOutboxRow(dbName: string, record: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readwrite");
      tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

async function putSyncPublishedRow(dbName: string, record: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readwrite");
      tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

async function getAllNoteHeadRows(
  db: IDBDatabase,
): Promise<{ userId: string; noteId: string; path: string }[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_IDB_NOTE_HEADS_STORE, "readonly");
    const request = tx.objectStore(VAULT_IDB_NOTE_HEADS_STORE).getAll();
    request.onsuccess = () =>
      resolve(request.result as { userId: string; noteId: string; path: string }[]);
    request.onerror = () => reject(request.error);
  });
}

async function getNoteHeadRow(
  db: IDBDatabase,
  userId: string,
  noteId: string,
): Promise<
  { deleted?: boolean; currentRevisionId: string | null; path?: string } | undefined
> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_IDB_NOTE_HEADS_STORE, "readonly");
    const request = tx
      .objectStore(VAULT_IDB_NOTE_HEADS_STORE)
      .get(noteHeadRecordKey(userId, noteId));
    request.onsuccess = () =>
      resolve(
        request.result as { deleted?: boolean; currentRevisionId: string | null } | undefined,
      );
    request.onerror = () => reject(request.error);
  });
}

async function putNoteOnDb(dbName: string, record: Record<string, unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
      tx.objectStore(VAULT_IDB_STORE).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

async function getAllPublished(
  db: IDBDatabase,
): Promise<{ relayUrl?: string; nostrEventId: string }[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readonly");
    const request = tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE).getAll();
    request.onsuccess = () =>
      resolve(request.result as { relayUrl?: string; nostrEventId: string }[]);
    request.onerror = () => reject(request.error);
  });
}