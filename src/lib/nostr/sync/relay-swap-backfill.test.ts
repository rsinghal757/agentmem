import { beforeEach, describe, expect, test } from "bun:test";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { enqueueRevisionOutbox, flushOutboxEntry } from "./outbox-engine";
import { backfillRelayOutboxAncestors } from "./ancestor-outbox-backfill";
import { ingestRevisionBatch } from "./inbox-batch";
import type { RelayPublisher } from "./relay-publisher";

const userId = "relay-swap-user";
const relayA = "ws://relay-a";
const relayB = "ws://relay-b";

describe("relay swap backfill", () => {
  beforeEach(() => {
    resetVaultKeySessionForTests(new VaultKeySession(null));
  });

  test("changing relays enqueues ancestors for the new relay only", async () => {
    const outbox = createTestSyncOutboxStorage(indexedDB, `relay-swap-${randomUUID()}`);
    const storage = new InMemoryVaultStorage();
    const vaultId = "vault-swap";
    await storage.write(userId, "note.md", "body");
    const head = await storage.getNoteHead(userId, "note.md");
    const revision = await storage.getRevision(userId, head!.currentRevisionId!);

    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);

    const publishes: string[][] = [];
    const publisher: RelayPublisher = {
      async publish(_event, options) {
        publishes.push(options?.relayUrls ?? []);
        return (options?.relayUrls ?? []).map((relayUrl) => ({
          relayUrl,
          ok: true,
          message: "",
        }));
      },
      async queryEvents() {
        return [];
      },
      destroy() {},
    };

    await enqueueRevisionOutbox({
      outbox,
      userId,
      vaultId,
      revisionId: revision!.revisionId,
      relayUrls: [relayA],
    });
    await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayA] },
      userId,
      revision: revision!,
      vaultId,
    });
    expect(publishes[0]).toEqual([relayA]);

    const backfilled = await backfillRelayOutboxAncestors({
      userId,
      storage,
      outbox,
      vaultId,
      relayUrls: [relayA, relayB],
    });
    expect(backfilled).toBeGreaterThan(0);

    const row = await outbox.getEntry(userId, revision!.revisionId);
    expect(row?.relayAcks[relayA]).toBe("ok");
    expect(row?.relayAcks[relayB]).toBe("pending");

    row!.nextAttemptAt = Date.now();
    await outbox.updateEntry(row!);
    await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayA, relayB] },
      userId,
      revision: revision!,
      vaultId,
    });
    expect(publishes.at(-1)).toEqual([relayB]);

    const empty = new InMemoryVaultStorage();
    const pulledRevision = revision!;
    const counts = await ingestRevisionBatch(empty, userId, [pulledRevision]);
    expect(counts.applied).toBe(1);
    expect(await empty.read(userId, "note.md")).toBe("body");
  });
});