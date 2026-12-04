import { describe, expect, test, beforeEach } from "bun:test";
import type { ChatStorage } from "@/types/chat";

export const CHAT_CONTRACT_USER = "contract-chat-user";

const CONTRACT_USER = CHAT_CONTRACT_USER;

/**
 * Shared behavioural contract for every {@link ChatStorage} implementation.
 */
export function describeChatStorageContract(
  implementationName: string,
  createStorage: () => ChatStorage,
  options?: { beforeEachSetup?: (storage: ChatStorage) => void | Promise<void> },
): void {
  describe(`${implementationName} ChatStorage contract`, () => {
    let storage: ChatStorage;
    const threadId = `${CONTRACT_USER}:thread-a`;

    beforeEach(async () => {
      storage = createStorage();
      await options?.beforeEachSetup?.(storage);
    });

    test("create thread and list", async () => {
      await storage.createThread(CONTRACT_USER, threadId, "First");
      const threads = await storage.listThreads(CONTRACT_USER);
      expect(threads.some((t) => t.id === threadId && t.title === "First")).toBe(
        true,
      );
    });

    test("ensure thread, upsert and list messages", async () => {
      await storage.ensureThread(CONTRACT_USER, threadId);
      await storage.upsertMessages(CONTRACT_USER, threadId, [
        {
          messageUuid: "msg-1",
          role: "user",
          content: "Hello world",
        },
        {
          messageUuid: "msg-2",
          role: "assistant",
          content: "Hi there",
        },
      ]);

      const messages = await storage.listMessages(CONTRACT_USER, threadId);
      expect(messages).toHaveLength(2);
      expect(messages[0]?.messageUuid).toBe("msg-1");
      expect(messages[1]?.content).toBe("Hi there");

      const threads = await storage.listThreads(CONTRACT_USER);
      const thread = threads.find((t) => t.id === threadId);
      expect(thread?.preview).toContain("Hi there");
    });

    test("upsert updates message by uuid without changing createdAt order key", async () => {
      await storage.ensureThread(CONTRACT_USER, threadId);
      const createdAt = new Date("2026-01-01T00:00:00.000Z");
      await storage.upsertMessages(CONTRACT_USER, threadId, [
        {
          messageUuid: "msg-1",
          role: "user",
          content: "v1",
          createdAt,
        },
      ]);
      await storage.upsertMessages(CONTRACT_USER, threadId, [
        {
          messageUuid: "msg-1",
          role: "user",
          content: "v2",
          createdAt: new Date("2026-02-01T00:00:00.000Z"),
        },
      ]);

      const messages = await storage.listMessages(CONTRACT_USER, threadId);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.content).toBe("v2");
      expect(messages[0]?.createdAt.toISOString()).toBe(createdAt.toISOString());
    });

    test("update title and clear messages", async () => {
      await storage.createThread(CONTRACT_USER, threadId, "Draft");
      await storage.upsertMessages(CONTRACT_USER, threadId, [
        { messageUuid: "m1", role: "user", content: "x" },
      ]);
      await storage.updateThreadTitle(CONTRACT_USER, threadId, "Renamed");
      await storage.clearThreadMessages(CONTRACT_USER, threadId);

      const threads = await storage.listThreads(CONTRACT_USER);
      const thread = threads.find((t) => t.id === threadId);
      expect(thread?.title).toBe("Renamed");
      expect(thread?.preview).toBeNull();

      const messages = await storage.listMessages(CONTRACT_USER, threadId);
      expect(messages).toHaveLength(0);
    });

    test("delete thread removes messages", async () => {
      await storage.createThread(CONTRACT_USER, threadId);
      await storage.upsertMessages(CONTRACT_USER, threadId, [
        { messageUuid: "m1", role: "user", content: "bye" },
      ]);
      await storage.deleteThread(CONTRACT_USER, threadId);

      expect((await storage.listThreads(CONTRACT_USER)).some((t) => t.id === threadId)).toBe(
        false,
      );
      expect(await storage.listMessages(CONTRACT_USER, threadId)).toHaveLength(0);
    });

    test("isolates users", async () => {
      await storage.createThread("user-a", "user-a:t1", "A");
      await storage.createThread("user-b", "user-b:t1", "B");
      expect((await storage.listThreads("user-a")).every((t) => t.title === "A")).toBe(
        true,
      );
      expect((await storage.listThreads("user-b")).every((t) => t.title === "B")).toBe(
        true,
      );
    });
  });
}