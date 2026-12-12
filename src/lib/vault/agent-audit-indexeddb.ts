import {
  sanitizeAgentEditAuditEntryForStorage,
  type AgentEditAuditEntry,
} from "@/lib/agent/agent-edit-audit";

export const AGENT_AUDIT_IDB_NAME = "agentmem-agent-audit";
export const AGENT_AUDIT_IDB_VERSION = 1;
export const AGENT_AUDIT_IDB_STORE = "edits";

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

export class AgentEditAuditIndexedDb {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory: IdbFactoryLike =
      globalThis.indexedDB as IdbFactoryLike,
  ) {}

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(
          AGENT_AUDIT_IDB_NAME,
          AGENT_AUDIT_IDB_VERSION,
        );
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(AGENT_AUDIT_IDB_STORE)) {
            const store = db.createObjectStore(AGENT_AUDIT_IDB_STORE, {
              keyPath: "id",
            });
            store.createIndex("by_user_created", ["userId", "createdAt"], {
              unique: false,
            });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("Failed to open agent audit IndexedDB"));
      });
    }
    return this.dbPromise;
  }

  async append(entry: AgentEditAuditEntry): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readwrite");
    // Defense in depth: never persist plaintext Markdown bodies in the audit DB.
    tx.objectStore(AGENT_AUDIT_IDB_STORE).put(
      sanitizeAgentEditAuditEntryForStorage(entry),
    );
    await idbTransactionDone(tx);
  }

  async listForUser(userId: string, limit = 50): Promise<AgentEditAuditEntry[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readonly");
    const index = tx.objectStore(AGENT_AUDIT_IDB_STORE).index("by_user_created");
    const range = IDBKeyRange.bound([userId, 0], [userId, Number.MAX_SAFE_INTEGER]);
    const rows = await idbRequest<AgentEditAuditEntry[]>(index.getAll(range));
    await idbTransactionDone(tx);
    return rows
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  async getById(userId: string, id: string): Promise<AgentEditAuditEntry | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readonly");
    const row = await idbRequest<AgentEditAuditEntry | undefined>(
      tx.objectStore(AGENT_AUDIT_IDB_STORE).get(id),
    );
    await idbTransactionDone(tx);
    if (!row || row.userId !== userId) {
      return null;
    }
    return row;
  }

  async clearUser(userId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readwrite");
    const store = tx.objectStore(AGENT_AUDIT_IDB_STORE);
    const index = store.index("by_user_created");
    const range = IDBKeyRange.bound([userId, 0], [userId, Number.MAX_SAFE_INTEGER]);
    const rows = await idbRequest<AgentEditAuditEntry[]>(index.getAll(range));
    for (const row of rows) {
      store.delete(row.id);
    }
    await idbTransactionDone(tx);
  }
}

let defaultAuditStore: AgentEditAuditIndexedDb | null = null;

export function getAgentEditAuditStore(): AgentEditAuditIndexedDb {
  if (!defaultAuditStore) {
    defaultAuditStore = new AgentEditAuditIndexedDb();
  }
  return defaultAuditStore;
}

export function setAgentEditAuditStore(store: AgentEditAuditIndexedDb | null): void {
  defaultAuditStore = store;
}