import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { flushOutboxEntry } from "./outbox-engine";
import { createSimplePoolPublisher } from "./relay-publisher";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import type { Event } from "nostr-tools";
import {
  pullRevisionsFromRelays,
  reconcileSyncVaultIdentity,
  resetSyncCoordinatorForTests,
  resolveVaultIdForSync,
} from "./sync-coordinator";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";

bindNostrPoolWebSocket(globalThis.WebSocket);

function mockLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => void map.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

describe("relay integration (mock ws)", () => {
  let relay: MockNostrRelay;
  let relayAuth: MockNostrRelay;
  const userId = "relay-user";
  let signer: MemoryNostrSigner;
  let pubkey: string;
  let vaultId: string;
  let storage: IndexedDbVaultStorage;
  let outbox: ReturnType<typeof createTestSyncOutboxStorage>;
  let previousLocalStorage: Storage | undefined;

  beforeEach(async () => {
    resetSyncCoordinatorForTests();
    resetVaultKeySessionForTests();
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();
    relay = new MockNostrRelay();
    relayAuth = new MockNostrRelay({ requireAuth: true });
    relay.start();
    relayAuth.start();

    const secret = generateSecretKey();
    signer = new MemoryNostrSigner(secret);
    pubkey = getPublicKey(secret);

    storage = new IndexedDbVaultStorage(indexedDB, `agentmem-vault-test-${randomUUID()}`);
    outbox = createTestSyncOutboxStorage(indexedDB, `relay-outbox-${randomUUID()}`);

    vaultId = (await reconcileSyncVaultIdentity({
      userId,
      outbox,
      signer,
      driver: globalThis.localStorage,
    }))!;
    expect(vaultId).toBeTruthy();
  });

  afterEach(() => {
    relay.stop();
    relayAuth.stop();
    resetSyncCoordinatorForTests();
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  async function revisionFromWrite(path: string, markdown: string) {
    await storage.write(userId, path, markdown);
    const head = await storage.getNoteHead(userId, path);
    if (!head?.currentRevisionId) throw new Error("missing revision");
    const revision = await storage.getRevision(userId, head.currentRevisionId);
    if (!revision) throw new Error("missing revision row");
    return revision;
  }

  test("publish stores ciphertext event without plaintext leak", async () => {
    const revision = await revisionFromWrite("secret.md", "top secret note body");
    const settings = { version: 1 as const, syncEnabled: true, relayUrls: [relay.url] };
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relay.url]: "pending" },
    });

    const publisher = createSimplePoolPublisher({ relayUrls: settings.relayUrls, signer });
    try {
      const result = await flushOutboxEntry({
        outbox,
        publisher,
        signer,
        authorPubkeyHex: pubkey,
        settings,
        userId,
        revision,
        vaultId,
      });
      expect(result.outcome).toBe("published");
      expect(relay.events.length).toBe(1);
      const wire = JSON.stringify(relay.events[0]);
      expect(wire.includes("top secret note body")).toBe(false);
      expect(wire.includes("secret.md")).toBe(false);
    } finally {
      publisher.destroy();
    }
  });

  test("NIP-42 AUTH relay accepts publish", async () => {
    const revision = await revisionFromWrite("auth.md", "auth body");
    const settings = { version: 1 as const, syncEnabled: true, relayUrls: [relayAuth.url] };
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relayAuth.url]: "pending" },
    });
    const publisher = createSimplePoolPublisher({ relayUrls: settings.relayUrls, signer });
    try {
      const result = await flushOutboxEntry({
        outbox,
        publisher,
        signer,
        authorPubkeyHex: pubkey,
        settings,
        userId,
        revision,
        vaultId,
      });
      expect(result.outcome).toBe("published");
      expect(relayAuth.events.length).toBe(1);
    } finally {
      publisher.destroy();
    }
  });

  test("fresh receiver pulls from auth relay without publishing first", async () => {
    const revision = await revisionFromWrite("fresh-pull.md", "auth relay body");
    const publishSettings = {
      version: 1 as const,
      syncEnabled: true,
      relayUrls: [relayAuth.url],
    };
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relayAuth.url]: "pending" },
    });
    const publisher = createSimplePoolPublisher({
      relayUrls: publishSettings.relayUrls,
      signer,
    });
    try {
      await flushOutboxEntry({
        outbox,
        publisher,
        signer,
        authorPubkeyHex: pubkey,
        settings: publishSettings,
        userId,
        revision,
        vaultId,
      });
    } finally {
      publisher.destroy();
    }
    expect(relayAuth.events.length).toBeGreaterThan(0);

    const receiver = new IndexedDbVaultStorage(
      indexedDB,
      `agentmem-vault-receiver-${randomUUID()}`,
    );
    const pull = await pullRevisionsFromRelays({
      userId,
      signer,
      settings: publishSettings,
      storage: receiver,
    });
    expect(pull.ingested).toBeGreaterThan(0);
    expect(await receiver.read(userId, revision.path)).toBe("auth relay body");
  });

  test("pull ingests published revision into empty vault", async () => {
    const revision = await revisionFromWrite("remote.md", "from relay");
    const settings = { version: 1 as const, syncEnabled: true, relayUrls: [relay.url] };
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relay.url]: "pending" },
    });
    const publisher = createSimplePoolPublisher({ relayUrls: settings.relayUrls, signer });
    try {
      await flushOutboxEntry({
        outbox,
        publisher,
        signer,
        authorPubkeyHex: pubkey,
        settings,
        userId,
        revision,
        vaultId,
      });
    } finally {
      publisher.destroy();
    }

    const empty = new IndexedDbVaultStorage(indexedDB, `agentmem-vault-test-${randomUUID()}`);
    const pull = await pullRevisionsFromRelays({
      userId,
      signer,
      settings,
      storage: empty,
    });
    expect(pull.ingested).toBeGreaterThan(0);
    expect(await empty.read(userId, revision.path)).toBe("from relay");
  });

  test("pull skips foreign-vault and invalid events without blocking ingest", async () => {
    const revision = await revisionFromWrite("filtered.md", "kept");
    const settings = { version: 1 as const, syncEnabled: true, relayUrls: [relay.url] };
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relay.url]: "pending" },
    });
    const publisher = createSimplePoolPublisher({ relayUrls: settings.relayUrls, signer });
    try {
      await flushOutboxEntry({
        outbox,
        publisher,
        signer,
        authorPubkeyHex: pubkey,
        settings,
        userId,
        revision,
        vaultId,
      });
    } finally {
      publisher.destroy();
    }

    const foreignRevision = createNoteRevision({
      noteId: "foreign-note",
      revisionId: randomUUID(),
      path: "foreign.md",
      markdown: "drop me",
      operation: "create",
      parentRevisionIds: [],
    });
    const { event: foreignEvent } = await buildSignedRevisionEvent({
      signer,
      authorPubkeyHex: pubkey,
      vaultId: "foreign-vault-not-local",
      revision: foreignRevision,
    });
    relay.events.push(foreignEvent);
    relay.events.push({
      id: randomUUID().replace(/-/g, ""),
      pubkey,
      kind: 1,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: "not a revision",
      sig: "0".repeat(128),
    } as Event);

    const empty = new IndexedDbVaultStorage(indexedDB, `agentmem-vault-test-${randomUUID()}`);
    const pull = await pullRevisionsFromRelays({
      userId,
      signer,
      settings,
      storage: empty,
    });
    expect(pull.ingested).toBe(1);
    expect(await empty.read(userId, revision.path)).toBe("kept");
    expect(await empty.exists(userId, foreignRevision.path)).toBe(false);
  });
});