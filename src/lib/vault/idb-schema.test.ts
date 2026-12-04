import { describe, expect, test, beforeEach } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  runVaultIdbUpgrade,
  VAULT_IDB_NAME,
  VAULT_IDB_META_STORE,
  VAULT_IDB_STORE,
  VAULT_IDB_REVISIONS_STORE,
} from "./idb-schema";
import { VAULT_SEARCH_IDB_STORE } from "@/lib/vault/retrieval/indexeddb-search-index";

const TEST_DB = `${VAULT_IDB_NAME}-schema-test`;

describe("vault IndexedDB schema upgrade", () => {
  beforeEach(async () => {
    await deleteDb(TEST_DB);
    await deleteDb(VAULT_IDB_NAME);
  });

  test("fresh install creates notes, revisions, and search stores with indexes", async () => {
    const db = await openDb(TEST_DB, 2, 0);
    expect(db.objectStoreNames.contains(VAULT_IDB_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_REVISIONS_STORE)).toBe(true);
    expect(db.objectStoreNames.contains(VAULT_IDB_META_STORE)).toBe(true);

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

    const v2 = await openDb(TEST_DB, 2, 1);
    const docs = await getAllSearchDocs(v2);
    expect(docs.length).toBe(1);
    expect(docs[0]?.path).toBe("legacy.md");
    v2.close();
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
      if (legacySetup && version === 1 && event.oldVersion < 1) {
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