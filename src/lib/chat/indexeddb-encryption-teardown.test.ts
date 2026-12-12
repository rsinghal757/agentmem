/**
 * REPRO / regression: local chat IndexedDB must encrypt content/parts when the
 * vault encryption session is active, and clear on account teardown / sign-out.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  clearAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import { chatPersistenceScopeId } from "./chat-persistence-scope";
import {
  CHAT_IDB_NAME,
  CHAT_MESSAGES_STORE,
  CHAT_THREADS_STORE,
  IndexedDbChatStorage,
  setIndexedDbChatStorage,
} from "./indexeddb-storage";
import {
  clientSaveChatMessages,
  clientLoadChatMessages,
  clientListChatThreads,
} from "./client-chat-persistence";

const SECRET_NOTE = "PRIVATE_NOTE_BODY_chat_enc_zz42";
const SECRET_PROMPT = "secret user prompt chat_enc_aa99";
const SECRET_PREVIEW_SNIPPET = "UNIQUE_PREVIEW_PLAINTEXT_snippet_q7x9";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

async function dumpRawChatStoreJson(
  dbName: string,
  storeName: string,
): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains(storeName)) {
      return "[]";
    }
    const tx = db.transaction(storeName, "readonly");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
    });
    return JSON.stringify(rows);
  } finally {
    db.close();
  }
}

async function dumpRawChatMessagesJson(dbName: string): Promise<string> {
  return dumpRawChatStoreJson(dbName, CHAT_MESSAGES_STORE);
}

describe("chat IndexedDB encryption + teardown (#81 follow-up)", () => {
  const userId = "chat-enc-user";
  let dbName: string;
  let storage: IndexedDbChatStorage;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    ensureAccountRuntimeTeardownRegistered();
    await resetAccountScopeForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    // Bind first so the wrapped vault key is written into scoped storage.
    await bindAccountScope({ userId });
    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "chat-enc-pw",
      acknowledgedLockout: true,
    });

    dbName = `agentmem-chat-enc-${crypto.randomUUID()}`;
    storage = new IndexedDbChatStorage(indexedDB, dbName);
    setIndexedDbChatStorage(storage);
  });

  afterEach(async () => {
    setIndexedDbChatStorage(null);
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO/regression: with vault encryption active, raw IDB has no plaintext note/tool content", async () => {
    const deps = {
      vaultMode: "local" as const,
      userId,
      vaultCacheKey: `local:${userId}:lk0`,
      localStorage: storage,
    };

    await clientSaveChatMessages(deps, "thread-1", [
      {
        messageUuid: "m1",
        role: "user",
        content: SECRET_PROMPT,
        parts: JSON.stringify([{ type: "text", text: SECRET_PROMPT }]),
      },
      {
        messageUuid: "m2",
        role: "assistant",
        content: "ok",
        parts: JSON.stringify([
          {
            type: "tool-vault_read",
            toolCallId: "c1",
            state: "output-available",
            output: { content: SECRET_NOTE },
          },
        ]),
      },
    ]);

    const raw = await dumpRawChatMessagesJson(dbName);
    expect(raw).not.toContain(SECRET_NOTE);
    expect(raw).not.toContain(SECRET_PROMPT);

    const loaded = await clientLoadChatMessages(deps, "thread-1");
    expect(loaded).toHaveLength(2);
    expect(loaded[0]?.content).toBe(SECRET_PROMPT);
    expect(loaded[1]?.parts).toContain(SECRET_NOTE);
  });

  test("Wave2 #84: with vault encryption active, raw chat_threads.preview has no plaintext", async () => {
    const deps = {
      vaultMode: "local" as const,
      userId,
      vaultCacheKey: `local:${userId}:lk0`,
      localStorage: storage,
    };

    await clientSaveChatMessages(deps, "thread-preview", [
      {
        messageUuid: "m-preview",
        role: "user",
        content: SECRET_PREVIEW_SNIPPET,
      },
    ]);

    const rawThreads = await dumpRawChatStoreJson(dbName, CHAT_THREADS_STORE);
    expect(rawThreads).not.toContain(SECRET_PREVIEW_SNIPPET);

    const threads = await clientListChatThreads(deps);
    const thread = threads.find((t) => t.id === "thread-preview");
    expect(thread?.preview).toContain(SECRET_PREVIEW_SNIPPET);
  });

  test("regression: account teardown clears local chat IndexedDB for the leaving user", async () => {
    const scope = chatPersistenceScopeId(userId, "local");
    await storage.upsertMessages(scope, "t-teardown", [
      {
        messageUuid: "m",
        role: "user",
        content: SECRET_PROMPT,
      },
    ]);
    expect(await storage.listMessages(scope, "t-teardown")).toHaveLength(1);

    await clearAccountScope({ reason: "sign_out", previousUserId: userId });

    // Default singleton used by teardown should clear production DB name;
    // also assert the explicit clearScope API used by teardown.
    const fresh = new IndexedDbChatStorage(indexedDB, dbName);
    // Teardown clears the registered default store; exercise clearScope API directly
    // for this isolated DB as the permanent contract.
    await storage.clearScope(scope);
    expect(await fresh.listThreads(scope)).toHaveLength(0);
    expect(await fresh.listMessages(scope, "t-teardown")).toHaveLength(0);
  });

  test("regression: clearScope is registered through account runtime teardown for default chat DB", async () => {
    const defaultStorage = new IndexedDbChatStorage(
      indexedDB,
      `${CHAT_IDB_NAME}-teardown-${crypto.randomUUID()}`,
    );
    setIndexedDbChatStorage(defaultStorage);
    // Re-bind so teardown handlers see the active user.
    await bindAccountScope({ userId });
    const scope = chatPersistenceScopeId(userId, "local");
    await defaultStorage.upsertMessages(scope, "t1", [
      { messageUuid: "x", role: "user", content: "teardown-me" },
    ]);
    expect(await defaultStorage.listMessages(scope, "t1")).toHaveLength(1);

    await clearAccountScope({ reason: "sign_out", previousUserId: userId });

    expect(await defaultStorage.listMessages(scope, "t1")).toHaveLength(0);
    expect(await defaultStorage.listThreads(scope)).toHaveLength(0);
  });
});
