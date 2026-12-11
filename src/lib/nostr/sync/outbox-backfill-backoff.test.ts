import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { enqueueMissingAncestorsForNote } from "./ancestor-outbox-backfill";
import { enqueueRevisionOutbox } from "./outbox-engine";
import { createTestSyncOutboxStorage } from "./outbox-storage";

describe("outbox backfill backoff preservation", () => {
  test("ancestor backfill skips failed destinations without resetting attemptCount", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    const outbox = createTestSyncOutboxStorage(indexedDB, `backoff-${randomUUID()}`);
    await storage.write(userId, "note.md", "v1");
    const head = await storage.getNoteHead(userId, "note.md");
    const revisionId = head!.currentRevisionId!;
    const relay = "ws://localhost:7777";
    const backoffUntil = Date.now() + 120_000;

    await outbox.enqueue({
      userId,
      revisionId,
      vaultId: "vault",
      status: "failed",
      attemptCount: 4,
      nextAttemptAt: backoffUntil,
      relayAcks: { [relay]: "failed" },
    });

    const enqueued = await enqueueMissingAncestorsForNote({
      userId,
      noteId: head!.noteId,
      storage,
      outbox,
      vaultId: "vault",
      relayUrls: [relay],
    });
    expect(enqueued).toBe(0);
    const row = await outbox.getEntry(userId, revisionId);
    expect(row?.attemptCount).toBe(4);
    expect(row?.nextAttemptAt).toBe(backoffUntil);
    expect(row?.status).toBe("failed");
  });

  test("enqueue merge keeps backoff when re-touching existing failed ack", async () => {
    const outbox = createTestSyncOutboxStorage(indexedDB, `merge-${randomUUID()}`);
    const userId = "u";
    const revisionId = randomUUID();
    const relay = "ws://r";
    const backoffUntil = Date.now() + 90_000;

    await outbox.enqueue({
      userId,
      revisionId,
      vaultId: "vault",
      status: "failed",
      attemptCount: 3,
      nextAttemptAt: backoffUntil,
      relayAcks: { [relay]: "failed" },
    });

    await enqueueRevisionOutbox({
      outbox,
      userId,
      vaultId: "vault",
      revisionId,
      relayUrls: [relay],
    });

    const row = await outbox.getEntry(userId, revisionId);
    expect(row?.attemptCount).toBe(3);
    expect(row?.nextAttemptAt).toBe(backoffUntil);
    expect(row?.status).toBe("failed");
    expect(row?.relayAcks[relay]).toBe("failed");
  });
});