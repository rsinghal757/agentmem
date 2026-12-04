import { vaultStorageKey } from "@/lib/vault/storage-keys";
import type { VaultSearchDocument, VaultSearchIndex } from "./types";

export const VAULT_SEARCH_IDB_STORE = "search_docs";

export interface VaultSearchDocRecord extends VaultSearchDocument {
  key: string;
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

  async remove(userId: string, path: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_SEARCH_IDB_STORE).delete(vaultStorageKey(userId, path));
    await idbTransactionDone(tx);
  }

  async removeAllForUser(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    const store = tx.objectStore(VAULT_SEARCH_IDB_STORE);
    const records = (await idbRequest(
      store.index("by_user").getAll(userId),
    )) as VaultSearchDocRecord[];
    for (const record of records) {
      store.delete(record.key);
    }
    await idbTransactionDone(tx);
  }

  async listForUser(userId: string): Promise<VaultSearchDocument[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readonly");
    const records = (await idbRequest(
      tx.objectStore(VAULT_SEARCH_IDB_STORE).index("by_user").getAll(userId),
    )) as VaultSearchDocRecord[];
    await idbTransactionDone(tx);
    return records.map(({ key: _key, ...doc }) => doc);
  }

  /** Wipe every search document (tests and dev reset). */
  async clear(): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_SEARCH_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_SEARCH_IDB_STORE).clear();
    await idbTransactionDone(tx);
  }
}

export function ensureSearchIndexStore(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(VAULT_SEARCH_IDB_STORE)) {
    const store = db.createObjectStore(VAULT_SEARCH_IDB_STORE, { keyPath: "key" });
    store.createIndex("by_user", "userId", { unique: false });
  }
}