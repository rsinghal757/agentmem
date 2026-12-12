/**
 * REPRO / regression: durable local chats must survive logout and account
 * switch. Runtime secrets clear; Account B cannot read Account A's chats;
 * returning to Account A restores chats intact.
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
  getVaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import { primeByokCredentialSession, peekByokCredentialSession } from "@/lib/inference/credentials/session";
import { chatPersistenceScopeId } from "./chat-persistence-scope";
import {
  IndexedDbChatStorage,
  setIndexedDbChatStorage,
} from "./indexeddb-storage";
import {
  clientSaveChatMessages,
  clientLoadChatMessages,
  clientListChatThreads,
} from "./client-chat-persistence";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("durable local chats across account changes & logout", () => {
  const userA = "user_chat_A";
  const userB = "user_chat_B";
  const SECRET_A = "ACCOUNT_A_DURABLE_CHAT_secret_m3";
  let ls: ReturnType<typeof memoryStorage>;
  let storage: IndexedDbChatStorage;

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
    storage = new IndexedDbChatStorage(
      indexedDB,
      `agentmem-chat-durable-${crypto.randomUUID()}`,
    );
    setIndexedDbChatStorage(storage);
    resetVaultKeySessionForTests(null);
  });

  afterEach(async () => {
    setIndexedDbChatStorage(null);
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO/regression: logout clears runtime secrets but preserves Account A chats", async () => {
    await bindAccountScope({ userId: userA });
    const scoped = getAccountScopedStorageDriver(userA)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "a-pw",
      acknowledgedLockout: true,
    });
    primeByokCredentialSession({
      userId: userA,
      apiKey: "sk-live-should-clear",
      providerKind: "openai",
      providerId: "openai",
      modelId: "gpt-4o",
    });
    expect(peekByokCredentialSession(userA)?.apiKey).toBe("sk-live-should-clear");

    const depsA = {
      vaultMode: "local" as const,
      userId: userA,
      vaultCacheKey: `local:${userA}:lk0`,
      localStorage: storage,
    };
    await clientSaveChatMessages(depsA, "thread-a", [
      { messageUuid: "m1", role: "user", content: SECRET_A },
    ]);
    expect(await clientLoadChatMessages(depsA, "thread-a")).toHaveLength(1);

    await clearAccountScope({ reason: "sign_out", previousUserId: userA });

    // Runtime secrets cleared
    expect(peekByokCredentialSession(userA)).toBeNull();
    expect(getVaultKeySession().isUnlocked()).toBe(false);

    // Durable chats remain under Account A's scope
    const scopeA = chatPersistenceScopeId(userA, "local");
    expect(await storage.listMessages(scopeA, "thread-a")).toHaveLength(1);
    expect(await storage.listThreads(scopeA)).toHaveLength(1);
  });

  test("REPRO/regression: switch A→B does not delete A; B cannot read A; return restores A", async () => {
    await bindAccountScope({ userId: userA });
    const depsA = {
      vaultMode: "local" as const,
      userId: userA,
      vaultCacheKey: `local:${userA}:lk0`,
      localStorage: storage,
    };
    await clientSaveChatMessages(depsA, "thread-a", [
      { messageUuid: "m1", role: "user", content: SECRET_A },
    ]);

    await bindAccountScope({ userId: userB, reason: "account_switch" });
    const depsB = {
      vaultMode: "local" as const,
      userId: userB,
      vaultCacheKey: `local:${userB}:lk0`,
      localStorage: storage,
    };
    await clientSaveChatMessages(depsB, "thread-b", [
      { messageUuid: "mb", role: "user", content: "B only" },
    ]);

    // Isolation: B's client API only sees B
    const threadsB = await clientListChatThreads(depsB);
    expect(threadsB.every((t) => t.id !== "thread-a")).toBe(true);
    expect(await clientLoadChatMessages(depsB, "thread-a")).toHaveLength(0);

    // A's durable rows still present in storage under A's scope
    const scopeA = chatPersistenceScopeId(userA, "local");
    expect(await storage.listMessages(scopeA, "thread-a")).toHaveLength(1);

    await bindAccountScope({ userId: userA, reason: "account_switch" });
    expect(await clientLoadChatMessages(depsA, "thread-a")).toHaveLength(1);
    expect((await clientLoadChatMessages(depsA, "thread-a"))[0]?.content).toBe(
      SECRET_A,
    );
    const threadsA = await clientListChatThreads(depsA);
    expect(threadsA.some((t) => t.id === "thread-a")).toBe(true);
    expect(threadsA.every((t) => t.id !== "thread-b")).toBe(true);
  });
});
