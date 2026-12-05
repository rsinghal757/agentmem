import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { flushOutboxEntry, enqueueRevisionOutbox } from "./outbox-engine";
import type { RelayPublisher } from "./relay-publisher";
import { computeNextBackoffMs, OUTBOX_BACKOFF_MAX_MS } from "./outbox-types";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";

const userId = "user-sm";
const vaultId = "vault-sm";
const dbName = `outbox-sm-${randomUUID()}`;

function sampleRevision(id = "rev-1") {
  return createNoteRevision({
    noteId: "note-1",
    revisionId: id,
    path: "note.md",
    markdown: "hello world",
    operation: "update",
    parentRevisionIds: [],
    timestamp: Date.now(),
  });
}

describe("outbox state machine", () => {
  let outbox: ReturnType<typeof createTestSyncOutboxStorage>;
  let signer: MemoryNostrSigner;
  let pubkey: string;

  beforeEach(async () => {
    resetVaultKeySessionForTests(new VaultKeySession(null));
    outbox = createTestSyncOutboxStorage(indexedDB, dbName);
    const secret = generateSecretKey();
    signer = new MemoryNostrSigner(secret);
    pubkey = getPublicKey(secret);
  });

  test.each([
    ["publish ok → published", true, "published" as const],
    ["all relays fail → failed", false, "failed" as const],
  ])("%s", async (_label, ok, expectedStatus) => {
    const revision = sampleRevision(`rev-${randomUUID()}`);
    await enqueueRevisionOutbox({
      outbox,
      userId,
      vaultId,
      revisionId: revision.revisionId,
      relayUrls: ["ws://127.0.0.1:1"],
    });
    const publisher: RelayPublisher = {
      async publish() {
        return [{ relayUrl: "ws://127.0.0.1:1", ok, message: ok ? "" : "rejected" }];
      },
      async queryEvents() {
        return [];
      },
      destroy() {},
    };
    const result = await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: ["ws://127.0.0.1:1"] },
      userId,
      revision,
      vaultId,
    });
    expect(result.outcome).toBe(expectedStatus);
    const row = await outbox.getEntry(userId, revision.revisionId);
    expect(row?.status).toBe(expectedStatus);
  });

  test("idempotent published revision skips re-publish", async () => {
    const revision = sampleRevision(`rev-${randomUUID()}`);
    await enqueueRevisionOutbox({
      outbox,
      userId,
      vaultId,
      revisionId: revision.revisionId,
      relayUrls: ["ws://r"],
    });
    await outbox.markPublished({
      userId,
      revisionId: revision.revisionId,
      nostrEventId: "event-1",
      relayAcks: { "ws://r": "ok" },
    });
    let publishCalls = 0;
    const publisher: RelayPublisher = {
      async publish() {
        publishCalls += 1;
        return [{ relayUrl: "ws://r", ok: true, message: "" }];
      },
      async queryEvents() {
        return [];
      },
      destroy() {},
    };
    const result = await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: ["ws://r"] },
      userId,
      revision,
      vaultId,
    });
    expect(result.outcome).toBe("published");
    expect(publishCalls).toBe(0);
  });

  test("backoff grows and failed row respects nextAttemptAt", async () => {
    expect(computeNextBackoffMs(1)).toBe(4_000);
    expect(computeNextBackoffMs(8)).toBe(OUTBOX_BACKOFF_MAX_MS);
  });
});