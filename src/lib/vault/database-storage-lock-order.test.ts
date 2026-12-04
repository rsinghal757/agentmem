import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { DatabaseVaultStorage } from "./database-storage";
import { acquireVaultMutationLocks } from "./database-storage-locks";
import { createMockVaultDb } from "./mock-vault-db";
import { planVaultAdvisoryLockKeys } from "./vault-postgres-locks";

type LockEvent = "advisory" | "for_update";

function assertAdvisoryBeforeRowLocks(events: LockEvent[]) {
  let advisoriesBeforeFirstRowLock = 0;
  let sawRowLock = false;
  for (const event of events) {
    if (event === "advisory") {
      if (!sawRowLock) advisoriesBeforeFirstRowLock += 1;
      continue;
    }
    if (!sawRowLock) {
      expect(advisoriesBeforeFirstRowLock).toBeGreaterThan(0);
      sawRowLock = true;
    }
  }
  expect(events.some((e) => e === "for_update")).toBe(true);
}

describe("hosted vault lock order", () => {
  test("planVaultAdvisoryLockKeys sorts note before path for same suffix ordering", () => {
    const keys = planVaultAdvisoryLockKeys("u", {
      paths: ["z.md", "a.md"],
      noteIds: ["note-b", "note-a"],
    });
    expect(keys).toEqual([
      "vault:note:u:note-a",
      "vault:note:u:note-b",
      "vault:path:u:a.md",
      "vault:path:u:z.md",
    ]);
  });

  test("acquireVaultMutationLocks runs advisories before FOR UPDATE", async () => {
    const events: LockEvent[] = [];
    const tx = {
      execute: async () => {
        events.push("advisory");
      },
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Object.assign(Promise.resolve([]), {
                for: async () => {
                  events.push("for_update");
                  return [];
                },
              }),
          }),
        }),
      }),
    };
    await acquireVaultMutationLocks(tx as never, "user", {
      noteIds: ["n1"],
      paths: ["p.md"],
    });
    assertAdvisoryBeforeRowLocks(events);
  });

  test.each([
    "write",
    "delete",
    "move",
    "restore",
  ] as const)("DatabaseVaultStorage.%s advisory locks precede row locks", async (mutation) => {
    const lockEvents: LockEvent[] = [];
    const userId = `lock-${mutation}-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const updateRevisionId = randomUUID();

    const mock = createMockVaultDb({
      onLockEvent: (event) => lockEvents.push(event),
    });
    mock.seedNote({
      userId,
      noteId,
      path: "from.md",
      content: "body",
      currentRevisionId: updateRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "body",
      path: "from.md",
      schemaVersion: 1,
      meta: null,
    });
    mock.seedRevision({
      revisionId: updateRevisionId,
      userId,
      noteId,
      parentRevisionIds: JSON.stringify([createRevisionId]),
      operation: "update",
      content: "body",
      path: "from.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);

    if (mutation === "write") {
      await storage.write(userId, "from.md", "next");
    } else if (mutation === "delete") {
      await storage.delete(userId, "from.md");
    } else if (mutation === "move") {
      await storage.moveNote(userId, "from.md", "to.md");
    } else {
      await storage.restoreRevision(userId, createRevisionId);
    }

    assertAdvisoryBeforeRowLocks(lockEvents);
  });
});