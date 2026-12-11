import {
  VAULT_IDB_NAME,
  VAULT_IDB_SYNC_CURSORS_STORE,
  VAULT_IDB_VERSION,
  runVaultIdbUpgrade,
} from "@/lib/vault/indexeddb-vault-schema";
import {
  syncCursorRecordKey,
  vaultReconcileMetaKey,
  type SyncCursorRecordV1,
  type SyncVaultReconcileMetaV1,
} from "./sync-cursor-types";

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

async function idbPut(store: IDBObjectStore, value: unknown): Promise<void> {
  await idbRequest(store.put(value));
}

export class SyncCursorStorage {
  constructor(
    private readonly factory: Pick<IDBFactory, "open">,
    private readonly dbName: string = VAULT_IDB_NAME,
  ) {}

  private async openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = this.factory.open(this.dbName, VAULT_IDB_VERSION);
      request.onerror = () => reject(request.error ?? new Error("idb_open_failed"));
      request.onupgradeneeded = (event) => {
        const db = request.result;
        const tx = request.transaction;
        runVaultIdbUpgrade(db, tx, event.oldVersion);
      };
      request.onsuccess = () => resolve(request.result);
    });
  }

  async getCursor(
    userId: string,
    vaultId: string,
    relayUrl: string,
  ): Promise<SyncCursorRecordV1 | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readonly");
    const value = await idbRequest<SyncCursorRecordV1 | undefined>(
      tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE).get(
        syncCursorRecordKey(userId, vaultId, relayUrl),
      ),
    );
    await idbTransactionDone(tx);
    return value ?? null;
  }

  async listCursorsForUserVault(userId: string, vaultId: string): Promise<SyncCursorRecordV1[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readonly");
    const all = (await idbRequest<SyncCursorRecordV1[]>(
      tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE).getAll(),
    )) as SyncCursorRecordV1[];
    await idbTransactionDone(tx);
    return all.filter((row) => row.userId === userId && row.vaultId === vaultId);
  }

  async upsertCursor(input: {
    userId: string;
    vaultId: string;
    relayUrl: string;
    lastSeenCreatedAt: number;
    hydrated: boolean;
  }): Promise<SyncCursorRecordV1> {
    const existing = await this.getCursor(input.userId, input.vaultId, input.relayUrl);
    const now = Date.now();
    const record: SyncCursorRecordV1 = {
      key: syncCursorRecordKey(input.userId, input.vaultId, input.relayUrl),
      userId: input.userId,
      vaultId: input.vaultId,
      relayUrl: input.relayUrl,
      lastSeenCreatedAt: Math.max(
        existing?.lastSeenCreatedAt ?? 0,
        input.lastSeenCreatedAt,
      ),
      hydrated: existing?.hydrated === true || input.hydrated,
      updatedAt: now,
    };
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readwrite");
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE), record);
    await idbTransactionDone(tx);
    return record;
  }

  async getReconcileMeta(
    userId: string,
    vaultId: string,
  ): Promise<SyncVaultReconcileMetaV1 | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readonly");
    const value = await idbRequest<SyncVaultReconcileMetaV1 | undefined>(
      tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE).get(
        vaultReconcileMetaKey(userId, vaultId),
      ),
    );
    await idbTransactionDone(tx);
    return value ?? null;
  }

  async setReconcileMeta(input: {
    userId: string;
    vaultId: string;
    lastFullReconciliationAt: number;
  }): Promise<SyncVaultReconcileMetaV1> {
    const now = Date.now();
    const record: SyncVaultReconcileMetaV1 = {
      key: vaultReconcileMetaKey(input.userId, input.vaultId),
      userId: input.userId,
      vaultId: input.vaultId,
      kind: "vault_reconcile_meta",
      lastFullReconciliationAt: input.lastFullReconciliationAt,
      updatedAt: now,
    };
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readwrite");
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE), record);
    await idbTransactionDone(tx);
    return record;
  }

  async resetHydrationForUserVault(input: {
    userId: string;
    vaultId: string;
  }): Promise<void> {
    const rows = await this.listCursorsForUserVault(input.userId, input.vaultId);
    if (rows.length === 0) return;
    const now = Date.now();
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE);
    for (const row of rows) {
      await idbPut(store, {
        ...row,
        lastSeenCreatedAt: 0,
        hydrated: false,
        updatedAt: now,
      });
    }
    await idbTransactionDone(tx);
    await this.setReconcileMeta({
      userId: input.userId,
      vaultId: input.vaultId,
      lastFullReconciliationAt: 0,
    });
  }

  async clearCursorsForVaultRekey(input: {
    userId: string;
    fromVaultId: string;
    toVaultId: string;
  }): Promise<void> {
    const rows = await this.listCursorsForUserVault(input.userId, input.fromVaultId);
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_CURSORS_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_SYNC_CURSORS_STORE);
    for (const row of rows) {
      await idbRequest(store.delete(row.key));
      await idbPut(store, {
        ...row,
        key: syncCursorRecordKey(input.userId, input.toVaultId, row.relayUrl),
        vaultId: input.toVaultId,
        lastSeenCreatedAt: 0,
        hydrated: false,
        updatedAt: Date.now(),
      });
    }
    await idbTransactionDone(tx);
    await this.setReconcileMeta({
      userId: input.userId,
      vaultId: input.toVaultId,
      lastFullReconciliationAt: 0,
    });
  }
}

let sharedCursors: SyncCursorStorage | null = null;

export function getSyncCursorStorage(
  factory: Pick<IDBFactory, "open"> = globalThis.indexedDB,
  dbName?: string,
): SyncCursorStorage {
  if (!sharedCursors) {
    sharedCursors = new SyncCursorStorage(factory, dbName);
  }
  return sharedCursors;
}

export function resetSyncCursorStorageForTests(): void {
  sharedCursors = null;
}

export function createTestSyncCursorStorage(
  factory: Pick<IDBFactory, "open">,
  dbName: string,
): SyncCursorStorage {
  return new SyncCursorStorage(factory, dbName);
}