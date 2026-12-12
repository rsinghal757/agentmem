import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  clientClearChatMessages,
  clientCreateChatThread,
  clientDeleteChatThread,
  clientListChatThreads,
  clientLoadChatMessages,
  clientSaveChatMessages,
} from "./client-chat-persistence";
import { chatPersistenceScopeId } from "./chat-persistence-scope";
import { IndexedDbChatStorage } from "./indexeddb-storage";

describe("client chat persistence — local vs hosted", () => {
  let localStorage: IndexedDbChatStorage;
  let hostedCalls: Array<{ url: string; method: string; body?: string }>;

  beforeEach(() => {
    localStorage = new IndexedDbChatStorage(
      indexedDB,
      `agentmem-chat-test-${crypto.randomUUID()}`,
    );
    hostedCalls = [];
  });

  const localDeps = () => ({
    vaultMode: "local" as const,
    userId: "user-a",
    vaultCacheKey: "local:user-a:lk0",
    localStorage,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      hostedCalls.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ error: "should not hit hosted" }), {
        status: 500,
      });
    }) as typeof fetch,
  });

  test("REPRO/regression: local mode create/list/load/append/delete uses IndexedDB with zero hosted calls", async () => {
    const deps = localDeps();
    const created = await clientCreateChatThread(deps, {
      threadId: "thread-local-1",
      title: "Local chat",
    });
    expect(created.id).toBe("thread-local-1");

    await clientSaveChatMessages(deps, "thread-local-1", [
      {
        messageUuid: "m1",
        role: "user",
        content: "secret prompt",
        parts: JSON.stringify([{ type: "text", text: "secret prompt" }]),
      },
      {
        messageUuid: "m2",
        role: "assistant",
        content: "note excerpt",
        parts: JSON.stringify([
          {
            type: "tool-vault_read",
            toolCallId: "c1",
            state: "output-available",
            output: { content: "PRIVATE_NOTE_BODY" },
          },
        ]),
      },
    ]);

    const threads = await clientListChatThreads(deps);
    expect(threads.some((t) => t.id === "thread-local-1")).toBe(true);

    const messages = await clientLoadChatMessages(deps, "thread-local-1");
    expect(messages).toHaveLength(2);
    expect(messages[1]?.parts).toContain("PRIVATE_NOTE_BODY");

    await clientClearChatMessages(deps, "thread-local-1");
    expect(await clientLoadChatMessages(deps, "thread-local-1")).toHaveLength(0);

    await clientDeleteChatThread(deps, "thread-local-1");
    expect(await clientListChatThreads(deps)).toHaveLength(0);

    expect(hostedCalls).toEqual([]);
  });

  test("local chat survives lock-epoch / vaultCacheKey changes", async () => {
    const depsA = localDeps();
    const depsAfterUnlock = {
      ...depsA,
      // Unlock bumps lk epoch in vaultCacheKey; durable chat must stay visible.
      vaultCacheKey: "local:user-a:lk99",
    };

    await clientCreateChatThread(depsA, { threadId: "t-a", title: "A" });
    await clientSaveChatMessages(depsA, "t-a", [
      { messageUuid: "m", role: "user", content: "survives unlock" },
    ]);

    expect(await clientListChatThreads(depsAfterUnlock)).toHaveLength(1);
    const messages = await clientLoadChatMessages(depsAfterUnlock, "t-a");
    expect(messages[0]?.content).toBe("survives unlock");

    expect(chatPersistenceScopeId("user-a", "local")).toBe(
      chatPersistenceScopeId("user-a", "local"),
    );
  });

  test("local chat is isolated from a different userId", async () => {
    const depsA = localDeps();
    const depsOtherUser = {
      ...depsA,
      userId: "user-b",
      vaultCacheKey: "local:user-b:lk0",
    };

    await clientCreateChatThread(depsA, { threadId: "t-a", title: "A" });
    expect(await clientListChatThreads(depsOtherUser)).toHaveLength(0);
    expect(chatPersistenceScopeId("user-a", "local")).not.toBe(
      chatPersistenceScopeId("user-b", "local"),
    );
  });

  test("hosted mode still posts to /api/chat/threads and history", async () => {
    const deps = {
      vaultMode: "hosted" as const,
      userId: "user-a",
      vaultCacheKey: "hosted:user-a:lk0",
      localStorage,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        hostedCalls.push({
          url,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (url.includes("/api/chat/threads") && (init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ threads: [] }));
        }
        if (url.includes("/api/chat/threads") && init?.method === "POST") {
          return new Response(
            JSON.stringify({ thread: { id: "hosted-1", title: "New" } }),
          );
        }
        if (url.includes("/api/chat/history") && init?.method === "POST") {
          return new Response(JSON.stringify({ success: true }));
        }
        return new Response(JSON.stringify({ messages: [] }));
      }) as typeof fetch,
    };

    await clientCreateChatThread(deps, { threadId: "hosted-1" });
    await clientSaveChatMessages(deps, "hosted-1", [
      { messageUuid: "m1", role: "user", content: "hi" },
    ]);
    await clientListChatThreads(deps);

    expect(
      hostedCalls.some(
        (c) => c.url.includes("/api/chat/threads") && c.method === "POST",
      ),
    ).toBe(true);
    expect(
      hostedCalls.some(
        (c) => c.url.includes("/api/chat/history") && c.method === "POST",
      ),
    ).toBe(true);
  });
});
