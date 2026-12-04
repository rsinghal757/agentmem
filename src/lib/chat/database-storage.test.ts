import { describe, expect, test } from "bun:test";
import { DatabaseChatStorage } from "./database-storage";
import { ChatPersistenceUnavailableError } from "./errors";

describe("DatabaseChatStorage persistence errors", () => {
  const storage = new DatabaseChatStorage(async () => null);

  test("listThreads throws when database is not configured", async () => {
    await expect(storage.listThreads("user")).rejects.toBeInstanceOf(
      ChatPersistenceUnavailableError,
    );
  });

  test("upsertMessages throws when database is not configured", async () => {
    await expect(
      storage.upsertMessages("user", "thread", []),
    ).rejects.toBeInstanceOf(ChatPersistenceUnavailableError);
  });
});