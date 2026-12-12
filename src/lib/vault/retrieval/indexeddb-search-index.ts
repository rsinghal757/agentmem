import { ensureSearchDocsObjectStore, VAULT_IDB_META_STORE } from "@/lib/vault/idb-schema";
import { vaultStorageKey } from "@/lib/vault/storage-keys";
import {
  acceptIncrementalIndexWrite,
  acceptRebuildIndexWrite,
  nextIncrementalIndexVersion,
} from "./search-index-cas";
import { VAULT_SEARCH_INDEX_VERSION } from "./search-index-version";
import type {
  VaultSearchDocument,
  VaultSearchIndex,
  VaultSearchIndexWriteOutcome,
} from "./types";

export const VAULT_SEARCH_IDB_STORE = "search_docs";

export interface VaultSearchDocRecord extends VaultSearchDocument {
  key: string;
}

export interface VaultSearchBackfillMetaRecord {
  key: string;
  userId: string;
  searchIndexBackfilledAt: number;
  searchIndexVersion: number;
}

function backfillMetaKey(userId: string): string {
  return vaultStorageKey(userId, "__search_index_backfill__");
}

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

/** IndexedDB-backed incremental vault search index. */
export class IndexedDbVaultSearchIndex implements VaultSearchIndex {
  constructor(
    private readonly openDatabase: () => Promise<IDBDatabase>,
  ) {}

  async upsert(doc: VaultSearchDocument): Promise<void> {
    const db = await this.openDatabase();
    const record: VaultSearchDocRecord = {
      ...doc,
      key: vaultStorageKey(doc.userId, doc.path),
    };
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_SEARCH_IDB_STORE).put(record);
    await idbTransactionDone(tx);
  }

  async compareAndSetIncremental(
    doc: VaultSearchDocument,
  ): Promise<VaultSearchIndexWriteOutcome> {
    const db = await this.openDatabase();
    const key = vaultStorageKey(doc.userId, doc.path);
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    const store = tx.objectStore(VAULT_SEARCH_IDB_STORE);
    const existingRecord = await idbRequest<VaultSearchDocRecord | undefined>(store.get(key));
    const existing = existingRecord
      ? (({ key: _k, ...rest }) => rest)(existingRecord)
      : null;
    if (!acceptIncrementalIndexWrite(existing, doc)) {
      await idbTransactionDone(tx);
      return "skipped";
    }
    const record: VaultSearchDocRecord = {
      ...doc,
      indexVersion: nextIncrementalIndexVersion(existing),
      key,
    };
    store.put(record);
    await idbTransactionDone(tx);
    return "written";
  }

  async compareAndSetFromRebuild(
    doc: VaultSearchDocument,
    snapshot: {
      contentHash: string;
      updatedAt: number;
      content: string;
      indexVersion: number;
    },
  ): Promise<VaultSearchIndexWriteOutcome> {
    const db = await this.openDatabase();
    const key = vaultStorageKey(doc.userId, doc.path);
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    const store = tx.objectStore(VAULT_SEARCH_IDB_STORE);
    const existingRecord = await idbRequest<VaultSearchDocRecord | undefined>(store.get(key));
    const existing = existingRecord
      ? (({ key: _k, ...rest }) => rest)(existingRecord)
      : null;
    if (!acceptRebuildIndexWrite(existing, doc, snapshot)) {
      await idbTransactionDone(tx);
      return "skipped";
    }
    const record: VaultSearchDocRecord = {
      ...doc,
      indexVersion: existing?.indexVersion ?? 0,
      contentHash: snapshot.contentHash,
      key,
    };
    store.put(record);
    await idbTransactionDone(tx);
    return "written";
  }

  async getDocument(userId: string, path: string): Promise<VaultSearchDocument | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readonly");
    const record = await idbRequest<VaultSearchDocRecord | undefined>(
      tx.objectStore(VAULT_SEARCH_IDB_STORE).get(vaultStorageKey(userId, path)),
    );
    await idbTransactionDone(tx);
    if (!record) return null;
    const { key: _key, ...doc } = record;
    return { ...doc, headings: doc.headings ?? [] };
  }

  async remove(userId: string, path: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_SEARCH_IDB_STORE).delete(vaultStorageKey(userId, path));
    await idbTransactionDone(tx);
  }

  async removeAllForUser(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([VAULT_SEARCH_IDB_STORE, VAULT_IDB_META_STORE], "readwrite");
    const store = tx.objectStore(VAULT_SEARCH_IDB_STORE);
    const records = (await idbRequest(
      store.index("by_user").getAll(userId),
    )) as VaultSearchDocRecord[];
    for (const record of records) {
      store.delete(record.key);
    }
    tx.objectStore(VAULT_IDB_META_STORE).delete(backfillMetaKey(userId));
    await idbTransactionDone(tx);
  }

  async listForUser(userId: string): Promise<VaultSearchDocument[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readonly");
    const records = (await idbRequest(
      tx.objectStore(VAULT_SEARCH_IDB_STORE).index("by_user").getAll(userId),
    )) as VaultSearchDocRecord[];
    await idbTransactionDone(tx);
    return records.map(({ key: _key, ...doc }) => ({ ...doc, headings: doc.headings ?? [] }));
  }

  async isSearchIndexBackfillComplete(userId: string): Promise<boolean> {
    const db = await this.openDatabase();
    if (!db.objectStoreNames.contains(VAULT_IDB_META_STORE)) return false;
    const tx = db.transaction(VAULT_IDB_META_STORE, "readonly");
    const record = await idbRequest<VaultSearchBackfillMetaRecord | undefined>(
      tx.objectStore(VAULT_IDB_META_STORE).get(backfillMetaKey(userId)),
    );
    await idbTransactionDone(tx);
    return record?.searchIndexVersion === VAULT_SEARCH_INDEX_VERSION;
  }

  async markSearchIndexBackfillComplete(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_META_STORE, "readwrite");
    const record: VaultSearchBackfillMetaRecord = {
      key: backfillMetaKey(userId),
      userId,
      searchIndexBackfilledAt: Date.now(),
      searchIndexVersion: VAULT_SEARCH_INDEX_VERSION,
    };
    tx.objectStore(VAULT_IDB_META_STORE).put(record);
    await idbTransactionDone(tx);
  }

  async clearSearchIndexBackfillComplete(userId: string): Promise<void> {
    const db = await this.openDatabase();
    if (!db.objectStoreNames.contains(VAULT_IDB_META_STORE)) return;
    const tx = db.transaction(VAULT_IDB_META_STORE, "readwrite");
    tx.objectStore(VAULT_IDB_META_STORE).delete(backfillMetaKey(userId));
    await idbTransactionDone(tx);
  }

  /** Wipe every search document (tests and dev reset). */
  async clear(): Promise<void> {
    const db = await this.openDatabase();
    const stores: string[] = [VAULT_SEARCH_IDB_STORE];
    if (db.objectStoreNames.contains(VAULT_IDB_META_STORE)) {
      stores.push(VAULT_IDB_META_STORE);
    }
    const tx = db.transaction(stores, "readwrite");
    tx.objectStore(VAULT_SEARCH_IDB_STORE).clear();
    if (db.objectStoreNames.contains(VAULT_IDB_META_STORE)) {
      tx.objectStore(VAULT_IDB_META_STORE).clear();
    }
    await idbTransactionDone(tx);
  }
}

/** @deprecated Prefer {@link runVaultIdbUpgrade} during database open. */
export function ensureSearchIndexStore(db: IDBDatabase): void {
  ensureSearchDocsObjectStore(db, null);
}