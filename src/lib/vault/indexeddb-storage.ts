import type { VaultStorage } from "@/types/vault";
import {
  ensureSearchIndexStore,
  IndexedDbVaultSearchIndex,
} from "@/lib/vault/retrieval/indexeddb-search-index";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { upsertSearchDocument } from "@/lib/vault/retrieval/index-sync";
import { readVaultRetrievalSettings } from "@/lib/vault/retrieval/settings";
import { normalizeVaultPath } from "./paths";
import { filterVaultListedPaths, vaultStorageKey } from "./storage-keys";

export const VAULT_IDB_NAME = "agentmem-vault";
export const VAULT_IDB_VERSION = 2;
export const VAULT_IDB_STORE = "notes";

export interface VaultNoteRecord {
  key: string;
  userId: string;
  path: string;
  content: string;
  updatedAt: number;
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

/** Browser IndexedDB implementation of {@link VaultStorage}. */
export class IndexedDbVaultStorage implements VaultStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly searchIndex: IndexedDbVaultSearchIndex;

  constructor(
    private readonly factory: IdbFactoryLike =
      globalThis.indexedDB as IdbFactoryLike,
  ) {
    this.searchIndex = new IndexedDbVaultSearchIndex(() => this.openDatabase());
  }

  getSearchIndex(): VaultSearchIndex {
    return this.searchIndex;
  }

  /** Remove every note for one vault user (sign-out / account switch). */
  async clearUserNotes(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_STORE);
    const records = (await idbRequest(store.index("by_user").getAll(userId))) as VaultNoteRecord[];
    for (const record of records) {
      store.delete(record.key);
    }
    await idbTransactionDone(tx);
    await this.searchIndex.removeAllForUser(userId);
  }

  /** Remove every note in the object store (tests and dev reset). */
  async clear(): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_IDB_STORE).clear();
    await idbTransactionDone(tx);
    await this.searchIndex.clear();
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
          }
          ensureSearchIndexStore(db);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("Failed to open IndexedDB"));
      });
    }
    return this.dbPromise;
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const record = await idbRequest<VaultNoteRecord | undefined>(
      tx.objectStore(VAULT_IDB_STORE).get(vaultStorageKey(userId, filePath)),
    );
    await idbTransactionDone(tx);
    return record?.content ?? null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    const db = await this.openDatabase();
    const normalizedPath = normalizeVaultPath(filePath);
    const record: VaultNoteRecord = {
      key: vaultStorageKey(userId, normalizedPath),
      userId,
      path: normalizedPath,
      content,
      updatedAt: Date.now(),
    };
    const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_IDB_STORE).put(record);
    await idbTransactionDone(tx);

    const retrieval = readVaultRetrievalSettings();
    await upsertSearchDocument(this.searchIndex, userId, normalizedPath, content, {
      updatedAt: record.updatedAt,
      embeddingsEnabled: retrieval.localEmbeddingsEnabled,
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalizedPath = normalizeVaultPath(filePath);
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readwrite");
    tx.objectStore(VAULT_IDB_STORE).delete(vaultStorageKey(userId, normalizedPath));
    await idbTransactionDone(tx);
    await this.searchIndex.remove(userId, normalizedPath);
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

    const paths = records.map((r) => r.path);
    return filterVaultListedPaths(paths, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const record = await idbRequest<VaultNoteRecord | undefined>(
      tx.objectStore(VAULT_IDB_STORE).get(vaultStorageKey(userId, filePath)),
    );
    await idbTransactionDone(tx);
    return record !== undefined;
  }

  /** List paths with {@link VaultNoteRecord.updatedAt} for recent-note views. */
  async listWithUpdatedAt(userId: string): Promise<
    { path: string; updatedAt: number }[]
  > {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_STORE, "readonly");
    const records = await idbRequest<VaultNoteRecord[]>(
      tx.objectStore(VAULT_IDB_STORE).index("by_user").getAll(userId),
    );
    await idbTransactionDone(tx);
    return records.map((r) => ({ path: r.path, updatedAt: r.updatedAt }));
  }
}