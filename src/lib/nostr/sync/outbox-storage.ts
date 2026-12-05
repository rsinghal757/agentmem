import {
  VAULT_IDB_NAME,
  VAULT_IDB_SYNC_OUTBOX_STORE,
  VAULT_IDB_SYNC_PUBLISHED_STORE,
  VAULT_IDB_VERSION,
  runVaultIdbUpgrade,
} from "@/lib/vault/indexeddb-vault-schema";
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

async function idbGetByKey<T>(store: IDBObjectStore, key: string): Promise<T | null> {
  const result = await idbRequest(store.get(key));
  return (result as T | undefined) ?? null;
}

async function idbGetAll<T>(store: IDBObjectStore): Promise<T[]> {
  return idbRequest(store.getAll()) as Promise<T[]>;
}

async function idbPut(store: IDBObjectStore, value: unknown): Promise<void> {
  await idbRequest(store.put(value));
}
import type {
  OutboxEntryV1,
  PublishedRevisionRecordV1,
  OutboxEntryStatus,
} from "./outbox-types";
import { outboxEntryKey, publishedRecordKey } from "./outbox-types";

export class SyncOutboxStorage {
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

  async enqueue(entry: Omit<OutboxEntryV1, "key" | "createdAt" | "updatedAt">): Promise<OutboxEntryV1> {
    const now = Date.now();
    const record: OutboxEntryV1 = {
      ...entry,
      key: outboxEntryKey(entry.userId, entry.revisionId),
      createdAt: now,
      updatedAt: now,
    };
    const existing = await this.getEntry(entry.userId, entry.revisionId);
    if (existing?.status === "published") {
      return existing;
    }
    if (existing) {
      record.createdAt = existing.createdAt;
      record.status = existing.status === "failed" ? "pending" : existing.status;
      record.relayAcks = { ...existing.relayAcks, ...entry.relayAcks };
    }
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readwrite");
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE), record);
    await idbTransactionDone(tx);
    return record;
  }

  async getEntry(userId: string, revisionId: string): Promise<OutboxEntryV1 | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readonly");
    const value = await idbGetByKey<OutboxEntryV1>(
      tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE),
      outboxEntryKey(userId, revisionId),
    );
    await idbTransactionDone(tx);
    return value;
  }

  async listDueEntries(userId: string, now = Date.now()): Promise<OutboxEntryV1[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readonly");
    const all = await idbGetAll<OutboxEntryV1>(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE));
    await idbTransactionDone(tx);
    return all
      .filter(
        (row) =>
          row.userId === userId &&
          (row.status === "pending" || row.status === "failed") &&
          row.nextAttemptAt <= now,
      )
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async updateEntry(entry: OutboxEntryV1): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readwrite");
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE), {
      ...entry,
      updatedAt: Date.now(),
    });
    await idbTransactionDone(tx);
  }

  async transitionStatus(
    userId: string,
    revisionId: string,
    status: OutboxEntryStatus,
    patch: Partial<OutboxEntryV1> = {},
  ): Promise<OutboxEntryV1 | null> {
    const current = await this.getEntry(userId, revisionId);
    if (!current) return null;
    const next: OutboxEntryV1 = {
      ...current,
      ...patch,
      status,
      updatedAt: Date.now(),
    };
    await this.updateEntry(next);
    return next;
  }

  async markPublished(input: {
    userId: string;
    revisionId: string;
    nostrEventId: string;
    relayAcks: Record<string, "ok" | "failed" | "pending">;
  }): Promise<void> {
    const entry = await this.getEntry(input.userId, input.revisionId);
    if (!entry) return;
    await this.updateEntry({
      ...entry,
      status: "published",
      nostrEventId: input.nostrEventId,
      relayAcks: input.relayAcks,
      lastError: undefined,
    });
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readwrite");
    const record: PublishedRevisionRecordV1 = {
      key: publishedRecordKey(input.userId, input.revisionId),
      userId: input.userId,
      revisionId: input.revisionId,
      nostrEventId: input.nostrEventId,
      publishedAt: Date.now(),
    };
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE), record);
    await idbTransactionDone(tx);
  }

  async getPublishedEventId(userId: string, revisionId: string): Promise<string | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readonly");
    const record = await idbGetByKey<PublishedRevisionRecordV1>(
      tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE),
      publishedRecordKey(userId, revisionId),
    );
    await idbTransactionDone(tx);
    return record?.nostrEventId ?? null;
  }
}

export function createTestSyncOutboxStorage(
  factory: Pick<IDBFactory, "open">,
  dbName: string,
): SyncOutboxStorage {
  return new SyncOutboxStorage(factory, dbName);
}