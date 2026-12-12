import type {
  ChatMessageInput,
  ChatMessageRecord,
  ChatStorage,
  ChatThreadRecord,
} from "@/types/chat";
import {
  CHAT_THREAD_PREVIEW_MESSAGE_UUID,
  openChatFieldFromStorage,
  sealChatFieldForStorage,
} from "./chat-envelope";
import { previewFromContent } from "./preview";

export const CHAT_IDB_NAME = "agentmem-chat";
export const CHAT_IDB_VERSION = 1;
export const CHAT_THREADS_STORE = "chat_threads";
export const CHAT_MESSAGES_STORE = "chat_messages";

type IdbFactoryLike = Pick<IDBFactory, "open">;

type IdChatThread = {
  scopeId: string;
  id: string;
  title: string;
  preview: string | null;
  createdAt: string;
  updatedAt: string;
};

type IdChatMessage = {
  scopeId: string;
  threadId: string;
  messageUuid: string;
  role: string;
  content: string;
  parts: string | null;
  createdAt: string;
  /** Stable numeric id for API parity with Postgres ChatMessageRecord. */
  numericId: number;
};

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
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

function threadPrimaryKey(scopeId: string, threadId: string): string {
  return `${scopeId}\0${threadId}`;
}

function messagePrimaryKey(
  scopeId: string,
  threadId: string,
  messageUuid: string,
): string {
  return `${scopeId}\0${threadId}\0${messageUuid}`;
}

/**
 * Browser IndexedDB chat persistence for local-first vaults.
 * `userId` on the ChatStorage interface is the composite persistence scope
 * (`chatPersistenceScopeId(userId, vaultCacheKey)`).
 */
export class IndexedDbChatStorage implements ChatStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private nextNumericId = 1;

  constructor(
    private readonly factory: IdbFactoryLike = globalThis.indexedDB as IdbFactoryLike,
    private readonly dbName: string = CHAT_IDB_NAME,
  ) {}

  private openDatabase(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(this.dbName, CHAT_IDB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(CHAT_THREADS_STORE)) {
            const threads = db.createObjectStore(CHAT_THREADS_STORE, {
              keyPath: "pk",
            });
            threads.createIndex("by_scope_updated", ["scopeId", "updatedAt"], {
              unique: false,
            });
          }
          if (!db.objectStoreNames.contains(CHAT_MESSAGES_STORE)) {
            const messages = db.createObjectStore(CHAT_MESSAGES_STORE, {
              keyPath: "pk",
            });
            messages.createIndex("by_scope_thread", ["scopeId", "threadId"], {
              unique: false,
            });
          }
          if (!db.objectStoreNames.contains("meta")) {
            db.createObjectStore("meta", { keyPath: "key" });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("Failed to open chat IndexedDB"));
      });
    }
    return this.dbPromise;
  }

  private async allocateNumericId(db: IDBDatabase): Promise<number> {
    const tx = db.transaction("meta", "readwrite");
    const store = tx.objectStore("meta");
    const existing = await idbRequest<{ key: string; value: number } | undefined>(
      store.get("nextMessageId"),
    );
    const next = existing?.value ?? this.nextNumericId;
    store.put({ key: "nextMessageId", value: next + 1 });
    await idbTransactionDone(tx);
    this.nextNumericId = next + 1;
    return next;
  }

  async listThreads(scopeId: string): Promise<ChatThreadRecord[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(CHAT_THREADS_STORE, "readonly");
    const rows = await idbRequest<Array<IdChatThread & { pk: string }>>(
      tx.objectStore(CHAT_THREADS_STORE).getAll(),
    );
    await idbTransactionDone(tx);
    const filtered = rows
      .filter((row) => row.scopeId === scopeId)
      .sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );

    const opened: ChatThreadRecord[] = [];
    for (const row of filtered) {
      const preview = await openChatFieldFromStorage({
        value: row.preview,
        scopeId,
        threadId: row.id,
        messageUuid: CHAT_THREAD_PREVIEW_MESSAGE_UUID,
        field: "preview",
      });
      opened.push({
        id: row.id,
        title: row.title,
        preview,
        createdAt: new Date(row.createdAt),
        updatedAt: new Date(row.updatedAt),
      });
    }
    return opened;
  }

  async createThread(
    scopeId: string,
    threadId: string,
    title = "New chat",
  ): Promise<{ id: string; title: string }> {
    const db = await this.openDatabase();
    const pk = threadPrimaryKey(scopeId, threadId);
    const tx = db.transaction(CHAT_THREADS_STORE, "readwrite");
    const store = tx.objectStore(CHAT_THREADS_STORE);
    const existing = await idbRequest<(IdChatThread & { pk: string }) | undefined>(
      store.get(pk),
    );
    if (!existing) {
      const now = new Date().toISOString();
      store.put({
        pk,
        scopeId,
        id: threadId,
        title: title || "New chat",
        preview: null,
        createdAt: now,
        updatedAt: now,
      } satisfies IdChatThread & { pk: string });
    }
    await idbTransactionDone(tx);
    const thread = existing ?? {
      id: threadId,
      title: title || "New chat",
    };
    return { id: thread.id, title: thread.title };
  }

  async ensureThread(scopeId: string, threadId: string): Promise<void> {
    await this.createThread(scopeId, threadId);
  }

  async updateThreadTitle(
    scopeId: string,
    threadId: string,
    title: string,
  ): Promise<void> {
    const db = await this.openDatabase();
    const pk = threadPrimaryKey(scopeId, threadId);
    const tx = db.transaction(CHAT_THREADS_STORE, "readwrite");
    const store = tx.objectStore(CHAT_THREADS_STORE);
    const existing = await idbRequest<(IdChatThread & { pk: string }) | undefined>(
      store.get(pk),
    );
    if (!existing) {
      await idbTransactionDone(tx);
      return;
    }
    store.put({
      ...existing,
      title: title || "New chat",
      updatedAt: new Date().toISOString(),
    });
    await idbTransactionDone(tx);
  }

  async updateThreadPreview(
    scopeId: string,
    threadId: string,
    preview: string | null,
  ): Promise<void> {
    const db = await this.openDatabase();
    const pk = threadPrimaryKey(scopeId, threadId);
    const tx = db.transaction(CHAT_THREADS_STORE, "readwrite");
    const store = tx.objectStore(CHAT_THREADS_STORE);
    const existing = await idbRequest<(IdChatThread & { pk: string }) | undefined>(
      store.get(pk),
    );
    if (!existing) {
      await idbTransactionDone(tx);
      return;
    }
    store.put({
      ...existing,
      preview,
      updatedAt: new Date().toISOString(),
    });
    await idbTransactionDone(tx);
  }

  async deleteThread(scopeId: string, threadId: string): Promise<void> {
    await this.clearThreadMessages(scopeId, threadId);
    const db = await this.openDatabase();
    const tx = db.transaction(CHAT_THREADS_STORE, "readwrite");
    tx.objectStore(CHAT_THREADS_STORE).delete(threadPrimaryKey(scopeId, threadId));
    await idbTransactionDone(tx);
  }

  async listMessages(
    scopeId: string,
    threadId: string,
    limit = 300,
  ): Promise<ChatMessageRecord[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(CHAT_MESSAGES_STORE, "readonly");
    const rows = await idbRequest<Array<IdChatMessage & { pk: string }>>(
      tx.objectStore(CHAT_MESSAGES_STORE).getAll(),
    );
    await idbTransactionDone(tx);
    const filtered = rows
      .filter((row) => row.scopeId === scopeId && row.threadId === threadId)
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      )
      .slice(0, limit);

    const opened: ChatMessageRecord[] = [];
    for (const row of filtered) {
      const content =
        (await openChatFieldFromStorage({
          value: row.content,
          scopeId,
          threadId,
          messageUuid: row.messageUuid,
          field: "content",
        })) ?? "";
      const parts = await openChatFieldFromStorage({
        value: row.parts,
        scopeId,
        threadId,
        messageUuid: row.messageUuid,
        field: "parts",
      });
      opened.push({
        id: row.numericId,
        messageUuid: row.messageUuid,
        threadId: row.threadId,
        role: row.role,
        content,
        parts,
        createdAt: new Date(row.createdAt),
      });
    }
    return opened;
  }

  async upsertMessages(
    scopeId: string,
    threadId: string,
    messages: ChatMessageInput[],
  ): Promise<string> {
    await this.ensureThread(scopeId, threadId);
    const db = await this.openDatabase();
    let latestPreview = "";

    for (const msg of messages) {
      if (!msg.role || !msg.messageUuid || (!msg.content && !msg.parts)) {
        continue;
      }
      const partsValue =
        typeof msg.parts === "string"
          ? msg.parts
          : msg.parts
            ? JSON.stringify(msg.parts)
            : null;
      const messageUuid = String(msg.messageUuid);
      const sealedContent =
        (await sealChatFieldForStorage({
          value: msg.content,
          scopeId,
          threadId,
          messageUuid,
          field: "content",
        })) ?? "";
      const sealedParts = await sealChatFieldForStorage({
        value: partsValue,
        scopeId,
        threadId,
        messageUuid,
        field: "parts",
      });
      const pk = messagePrimaryKey(scopeId, threadId, messageUuid);
      const readTx = db.transaction(CHAT_MESSAGES_STORE, "readonly");
      const existing = await idbRequest<(IdChatMessage & { pk: string }) | undefined>(
        readTx.objectStore(CHAT_MESSAGES_STORE).get(pk),
      );
      await idbTransactionDone(readTx);

      const numericId =
        existing?.numericId ?? (await this.allocateNumericId(db));
      const createdAt = existing?.createdAt
        ?? (msg.createdAt ? new Date(msg.createdAt).toISOString() : new Date().toISOString());

      const writeTx = db.transaction(CHAT_MESSAGES_STORE, "readwrite");
      writeTx.objectStore(CHAT_MESSAGES_STORE).put({
        pk,
        scopeId,
        threadId,
        messageUuid,
        role: msg.role,
        content: sealedContent,
        parts: sealedParts,
        createdAt,
        numericId,
      } satisfies IdChatMessage & { pk: string });
      await idbTransactionDone(writeTx);
      latestPreview = previewFromContent(msg.content);
    }

    if (latestPreview) {
      const sealedPreview = await sealChatFieldForStorage({
        value: latestPreview,
        scopeId,
        threadId,
        messageUuid: CHAT_THREAD_PREVIEW_MESSAGE_UUID,
        field: "preview",
      });
      await this.updateThreadPreview(scopeId, threadId, sealedPreview);
      // Return plaintext preview to callers (listThreads opens envelopes).
      return latestPreview;
    } else {
      const db2 = await this.openDatabase();
      const pk = threadPrimaryKey(scopeId, threadId);
      const tx = db2.transaction(CHAT_THREADS_STORE, "readwrite");
      const store = tx.objectStore(CHAT_THREADS_STORE);
      const existing = await idbRequest<(IdChatThread & { pk: string }) | undefined>(
        store.get(pk),
      );
      if (existing) {
        store.put({
          ...existing,
          updatedAt: new Date().toISOString(),
        });
      }
      await idbTransactionDone(tx);
    }
    return latestPreview;
  }

  async clearThreadMessages(scopeId: string, threadId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(CHAT_MESSAGES_STORE, "readwrite");
    const store = tx.objectStore(CHAT_MESSAGES_STORE);
    const rows = await idbRequest<Array<IdChatMessage & { pk: string }>>(
      store.getAll(),
    );
    for (const row of rows) {
      if (row.scopeId === scopeId && row.threadId === threadId) {
        store.delete(row.pk);
      }
    }
    await idbTransactionDone(tx);
    await this.updateThreadPreview(scopeId, threadId, null);
  }

  /** Drop all threads and messages for a persistence scope (account teardown). */
  async clearScope(scopeId: string): Promise<void> {
    const db = await this.openDatabase();
    const messagesTx = db.transaction(CHAT_MESSAGES_STORE, "readwrite");
    const messageStore = messagesTx.objectStore(CHAT_MESSAGES_STORE);
    const messageRows = await idbRequest<Array<IdChatMessage & { pk: string }>>(
      messageStore.getAll(),
    );
    for (const row of messageRows) {
      if (row.scopeId === scopeId) {
        messageStore.delete(row.pk);
      }
    }
    await idbTransactionDone(messagesTx);

    const threadsTx = db.transaction(CHAT_THREADS_STORE, "readwrite");
    const threadStore = threadsTx.objectStore(CHAT_THREADS_STORE);
    const threadRows = await idbRequest<Array<IdChatThread & { pk: string }>>(
      threadStore.getAll(),
    );
    for (const row of threadRows) {
      if (row.scopeId === scopeId) {
        threadStore.delete(row.pk);
      }
    }
    await idbTransactionDone(threadsTx);
  }
}

let defaultIndexedDbChatStorage: IndexedDbChatStorage | null = null;

export function getIndexedDbChatStorage(): IndexedDbChatStorage {
  if (!defaultIndexedDbChatStorage) {
    defaultIndexedDbChatStorage = new IndexedDbChatStorage();
  }
  return defaultIndexedDbChatStorage;
}

export function setIndexedDbChatStorage(
  storage: IndexedDbChatStorage | null,
): void {
  defaultIndexedDbChatStorage = storage;
}
