import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import {
  listFailedOutboxEntries,
  resetRelayHydrationCursors,
  retryFailedOutboxEntries,
} from "./sync-recovery";

describe("sync recovery helpers", () => {
  test("resetRelayHydrationCursors marks relays unhydrated", async () => {
    const cursors = createTestSyncCursorStorage(indexedDB, `cursor-rec-${randomUUID()}`);
    const userId = "u";
    const vaultId = "vault-rec";
    await cursors.upsertCursor({
      userId,
      vaultId,
      relayUrl: "wss://relay.test",
      lastSeenCreatedAt: 999,
      hydrated: true,
    });
    await resetRelayHydrationCursors({ userId, vaultId }, { cursors });
    const row = await cursors.getCursor(userId, vaultId, "wss://relay.test");
    expect(row?.hydrated).toBe(false);
    expect(row?.lastSeenCreatedAt).toBe(0);
  });

  test("retryFailedOutboxEntries requeues failed rows", async () => {
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-rec-${randomUUID()}`);
    const userId = "out-user";
    const revisionId = randomUUID();
    await outbox.enqueue({
      userId,
      revisionId,
      vaultId: "v",
      status: "failed",
      attemptCount: 3,
      nextAttemptAt: Date.now() + 60_000,
      relayAcks: { "wss://r": "failed" },
    });
    const retried = await retryFailedOutboxEntries(userId, { outbox });
    expect(retried).toBe(1);
    const row = await outbox.getEntry(userId, revisionId);
    expect(row?.status).toBe("pending");
    const failed = await listFailedOutboxEntries(userId, { outbox });
    expect(failed).toHaveLength(0);
  });
});