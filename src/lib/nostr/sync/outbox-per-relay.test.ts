import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { enqueueRevisionOutbox, flushOutboxEntry } from "./outbox-engine";
import type { RelayPublisher } from "./relay-publisher";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";

const userId = "per-relay-user";
const vaultId = "vault-per-relay";
const relayA = "ws://relay-a";
const relayB = "ws://relay-b";

describe("outbox per-relay acknowledgements", () => {
  let outbox: ReturnType<typeof createTestSyncOutboxStorage>;
  let signer: MemoryNostrSigner;
  let pubkey: string;

  beforeEach(async () => {
    resetVaultKeySessionForTests(new VaultKeySession(null));
    outbox = createTestSyncOutboxStorage(indexedDB, `outbox-per-relay-${randomUUID()}`);
    const secret = generateSecretKey();
    signer = new MemoryNostrSigner(secret);
    pubkey = getPublicKey(secret);
  });

  test("partial relay success stays failed until all relays ack", async () => {
    const revision = createNoteRevision({
      noteId: "n",
      revisionId: randomUUID(),
      path: "note.md",
      markdown: "hi",
      operation: "update",
      parentRevisionIds: [],
    });
    await enqueueRevisionOutbox({
      outbox,
      userId,
      vaultId,
      revisionId: revision.revisionId,
      relayUrls: [relayA, relayB],
    });
    let publishCalls = 0;
    const publisher: RelayPublisher = {
      async publish(_event, options) {
        publishCalls += 1;
        const targets = options?.relayUrls ?? [relayA, relayB];
        if (publishCalls === 1) {
          return targets.map((relayUrl) => ({
            relayUrl,
            ok: relayUrl === relayA,
            message: relayUrl === relayA ? "" : "rejected",
          }));
        }
        return targets.map((relayUrl) => ({ relayUrl, ok: true, message: "" }));
      },
      async queryEvents() {
        return [];
      },
      destroy() {},
    };
    const first = await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayA, relayB] },
      userId,
      revision,
      vaultId,
    });
    expect(first.outcome).toBe("failed");
    const row = await outbox.getEntry(userId, revision.revisionId);
    expect(row?.status).toBe("failed");
    expect(row?.relayAcks[relayA]).toBe("ok");
    expect(row?.relayAcks[relayB]).toBe("failed");
    expect(await outbox.getPublishedEventId(userId, revision.revisionId)).toBeNull();

    row!.nextAttemptAt = Date.now();
    await outbox.updateEntry(row!);
    const second = await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: pubkey,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayA, relayB] },
      userId,
      revision,
      vaultId,
    });
    expect(second.outcome).toBe("published");
    expect(publishCalls).toBe(2);
    expect(await outbox.getPublishedEventId(userId, revision.revisionId)).not.toBeNull();
  });
});