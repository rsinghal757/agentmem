import {
  sanitizeAgentEditAuditEntryForStorage,
  type AgentEditAuditEntry,
} from "@/lib/agent/agent-edit-audit";

export const AGENT_AUDIT_IDB_NAME = "agentmem-agent-audit";
/** v1 = initial edits store; v2 = scrub legacy plaintext previousContent/nextContent. */
export const AGENT_AUDIT_IDB_VERSION = 2;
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

function ensureAgentAuditStore(db: IDBDatabase): IDBObjectStore | null {
  if (db.objectStoreNames.contains(AGENT_AUDIT_IDB_STORE)) {
    return null;
  }
  const store = db.createObjectStore(AGENT_AUDIT_IDB_STORE, {
    keyPath: "id",
  });
  store.createIndex("by_user_created", ["userId", "createdAt"], {
    unique: false,
  });
  return store;
}

/** Non-destructive scrub of legacy plaintext Markdown bodies on disk. */
export function scrubLegacyAgentAuditPlaintext(
  store: IDBObjectStore,
): void {
  const request = store.openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) {
      return;
    }
    const value = cursor.value as AgentEditAuditEntry;
    const sanitized = sanitizeAgentEditAuditEntryForStorage(value);
    if (
      value.previousContent !== undefined ||
      value.nextContent !== undefined
    ) {
      cursor.update(sanitized);
    }
    cursor.continue();
  };
}

export class AgentEditAuditIndexedDb {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory: IdbFactoryLike =
      globalThis.indexedDB as IdbFactoryLike,
    private readonly dbName: string = AGENT_AUDIT_IDB_NAME,
  ) {}

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(
          this.dbName,
          AGENT_AUDIT_IDB_VERSION,
        );
        request.onupgradeneeded = (event) => {
          const db = request.result;
          const tx = request.transaction;
          ensureAgentAuditStore(db);
          if (event.oldVersion < 2 && tx) {
            const store = tx.objectStore(AGENT_AUDIT_IDB_STORE);
            scrubLegacyAgentAuditPlaintext(store);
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
      .map((row) => sanitizeAgentEditAuditEntryForStorage(row))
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
    return sanitizeAgentEditAuditEntryForStorage(row);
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