import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { OUTBOX_PUBLISHING_LEASE_MS } from "./outbox-types";

describe("outbox stale publishing recovery", () => {
  test("publishing rows older than lease become due", async () => {
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-stale-${randomUUID()}`);
    const userId = "stale-user";
    const now = Date.now();
    await outbox.enqueue({
      userId,
      revisionId: "rev-stale",
      vaultId: "vault",
      status: "publishing",
      attemptCount: 1,
      nextAttemptAt: now,
      relayAcks: { "ws://x": "pending" },
    });
    const row = await outbox.getEntry(userId, "rev-stale");
    expect(row).not.toBeNull();
    await outbox.updateEntry({
      ...row!,
      updatedAt: now - OUTBOX_PUBLISHING_LEASE_MS - 1,
    });
    expect(await outbox.recoverStalePublishingRows(userId, now)).toBe(1);
    const recovered = await outbox.getEntry(userId, "rev-stale");
    expect(recovered?.status).toBe("failed");
    const due = await outbox.listDueEntries(userId, now);
    expect(due.some((entry) => entry.revisionId === "rev-stale")).toBe(true);
  });
});