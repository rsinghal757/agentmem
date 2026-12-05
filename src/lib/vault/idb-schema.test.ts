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
  VAULT_IDB_SYNC_OUTBOX_STORE,
  VAULT_IDB_SYNC_PUBLISHED_STORE,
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