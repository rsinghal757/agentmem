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
import {
  outboxEntryKey,
  publishedRelayRecordKey,
  publishedRecordKey,
  OUTBOX_PUBLISHING_LEASE_MS,
  relaysMissingPublication,
  type RelayAckState,
} from "./outbox-types";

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
    const existing = await this.getEntry(entry.userId, entry.revisionId);
    const record: OutboxEntryV1 = {
      ...entry,
      key: outboxEntryKey(entry.userId, entry.revisionId),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing) {
      record.attemptCount = existing.attemptCount;
      record.nextAttemptAt = existing.nextAttemptAt;
      record.nostrEventId = existing.nostrEventId ?? entry.nostrEventId;
      record.lastError = existing.lastError;

      const mergedAcks: Record<string, RelayAckState> = { ...existing.relayAcks };
      for (const [url, state] of Object.entries(entry.relayAcks)) {
        if (!(url in mergedAcks)) {
          mergedAcks[url] = state;
        }
      }
      record.relayAcks = mergedAcks;

      const missing = relaysMissingPublication(
        Object.keys(mergedAcks),
        mergedAcks,
      );
      if (existing.status === "published" && missing.length === 0) {
        return existing;
      }

      const newRelayUrls = Object.keys(entry.relayAcks).filter((url) => !(url in existing.relayAcks));
      if (newRelayUrls.length > 0 && existing.status === "published") {
        record.status = "pending";
      } else {
        record.status = existing.status;
      }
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

  async listAllEntriesForUser(userId: string): Promise<OutboxEntryV1[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readonly");
    const all = await idbGetAll<OutboxEntryV1>(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE));
    await idbTransactionDone(tx);
    return all.filter((row) => row.userId === userId);
  }

  async recoverStalePublishingRows(userId: string, now = Date.now()): Promise<number> {
    const rows = await this.listAllEntriesForUser(userId);
    let recovered = 0;
    for (const row of rows) {
      if (row.status !== "publishing") continue;
      if (now - row.updatedAt < OUTBOX_PUBLISHING_LEASE_MS) continue;
      await this.transitionStatus(userId, row.revisionId, "failed", {
        lastError: "publishing_lease_expired",
        nextAttemptAt: now,
      });
      recovered += 1;
    }
    return recovered;
  }

  /**
   * Under a *real* outbox flush Web Lock, any leftover `publishing` row is
   * abandoned — no other flush holds the critical section. Reset immediately
   * so Sync now cannot sit behind the 2-minute lease while the UI shows
   * outbox=1. Callers must skip this when `navigator.locks` is unavailable
   * (lock is a no-op) and rely on the 2-minute lease recovery instead.
   */
  async recoverAbandonedPublishingRows(
    userId: string,
    now = Date.now(),
  ): Promise<number> {
    const rows = await this.listAllEntriesForUser(userId);
    let recovered = 0;
    for (const row of rows) {
      if (row.status !== "publishing") continue;
      await this.transitionStatus(userId, row.revisionId, "failed", {
        lastError: "publishing_abandoned",
        nextAttemptAt: now,
      });
      recovered += 1;
    }
    return recovered;
  }

  async rekeyVaultId(userId: string, fromVaultId: string, toVaultId: string): Promise<number> {
    if (fromVaultId === toVaultId) return 0;
    const rows = await this.listAllEntriesForUser(userId);
    const revisionIds: string[] = [];
    let updated = 0;
    for (const row of rows) {
      if (row.vaultId !== fromVaultId) continue;
      revisionIds.push(row.revisionId);
      const relayAcks = Object.fromEntries(
        Object.keys(row.relayAcks).map((relayUrl) => [relayUrl, "pending" as const]),
      ) as Record<string, RelayAckState>;
      const next: OutboxEntryV1 = {
        ...row,
        vaultId: toVaultId,
        status: "pending",
        relayAcks,
        nextAttemptAt: Date.now(),
      };
      delete next.nostrEventId;
      delete next.lastError;
      await this.updateEntry(next);
      updated += 1;
    }
    if (revisionIds.length > 0) {
      await this.clearPublishedRecords(userId, revisionIds);
    }
    return updated;
  }

  async clearPublishedRecords(userId: string, revisionIds: string[]): Promise<void> {
    const targets = new Set(revisionIds);
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readwrite");
    const store = tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE);
    const all = await idbGetAll<PublishedRevisionRecordV1>(store);
    for (const row of all) {
      if (row.userId !== userId || !targets.has(row.revisionId)) continue;
      await idbRequest(store.delete(row.key));
    }
    await idbTransactionDone(tx);
  }

  async listDueEntries(userId: string, now = Date.now()): Promise<OutboxEntryV1[]> {
    await this.recoverStalePublishingRows(userId, now);
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readonly");
    const all = await idbGetAll<OutboxEntryV1>(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE));
    await idbTransactionDone(tx);
    return all
      .filter((row) => {
        if (row.userId !== userId) return false;
        if (row.status === "published") return false;
        if (row.status === "publishing") {
          return now - row.updatedAt >= OUTBOX_PUBLISHING_LEASE_MS;
        }
        return (row.status === "pending" || row.status === "failed") && row.nextAttemptAt <= now;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async updateEntry(entry: OutboxEntryV1): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_OUTBOX_STORE, "readwrite");
    await idbPut(tx.objectStore(VAULT_IDB_SYNC_OUTBOX_STORE), {
      ...entry,
      updatedAt: entry.updatedAt ?? Date.now(),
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

  async markPartialDelivery(input: {
    userId: string;
    revisionId: string;
    nostrEventId: string;
    relayAcks: Record<string, "ok" | "failed" | "pending">;
    lastError: string;
    nextAttemptAt: number;
  }): Promise<void> {
    const entry = await this.getEntry(input.userId, input.revisionId);
    if (!entry) return;
    await this.updateEntry({
      ...entry,
      status: "failed",
      nostrEventId: input.nostrEventId,
      relayAcks: input.relayAcks,
      lastError: input.lastError,
      nextAttemptAt: input.nextAttemptAt,
    });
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
    const store = tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE);
    const now = Date.now();
    for (const [relayUrl, state] of Object.entries(input.relayAcks) as [string, RelayAckState][]) {
      if (state !== "ok") continue;
      const record = {
        key: publishedRelayRecordKey(input.userId, input.revisionId, relayUrl),
        userId: input.userId,
        revisionId: input.revisionId,
        relayUrl,
        nostrEventId: input.nostrEventId,
        publishedAt: now,
      };
      await idbPut(store, record);
    }
    await idbTransactionDone(tx);
  }

  async isRelayPublished(userId: string, revisionId: string, relayUrl: string): Promise<boolean> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readonly");
    const record = await idbGetByKey<PublishedRevisionRecordV1>(
      tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE),
      publishedRelayRecordKey(userId, revisionId, relayUrl),
    );
    await idbTransactionDone(tx);
    return record != null;
  }

  async relaysPendingPublication(
    userId: string,
    revisionId: string,
    relayUrls: string[],
  ): Promise<string[]> {
    const entry = await this.getEntry(userId, revisionId);
    return relaysMissingPublication(relayUrls, entry?.relayAcks);
  }

  async getPublishedEventId(userId: string, revisionId: string): Promise<string | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(VAULT_IDB_SYNC_PUBLISHED_STORE, "readonly");
    const all = await idbGetAll<PublishedRevisionRecordV1>(
      tx.objectStore(VAULT_IDB_SYNC_PUBLISHED_STORE),
    );
    await idbTransactionDone(tx);
    const hit = all.find((row) => row.userId === userId && row.revisionId === revisionId);
    return hit?.nostrEventId ?? null;
  }
}

export function createTestSyncOutboxStorage(
  factory: Pick<IDBFactory, "open">,
  dbName: string,
): SyncOutboxStorage {
  return new SyncOutboxStorage(factory, dbName);
}