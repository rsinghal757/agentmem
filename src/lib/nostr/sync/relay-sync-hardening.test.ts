import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay, queryMockRelayEvents } from "@/lib/nostr/test/mock-relay";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import { createSimplePoolPublisher } from "./relay-publisher";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import { resetRelayDecryptQuarantineForTests } from "./relay-decrypt-quarantine";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import {
  pullRevisionsFromRelaysWithCursors,
  resetMultiDeviceSyncForTests,
} from "./multi-device-sync";
import {
  createHarnessDevice,
  pullDeviceToHead,
  startMultiDeviceHarness,
  withIsolatedDeviceDriver,
} from "./test/multi-device-harness";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import type { RelayPublisher } from "./relay-publisher";
import { resetRelaySyncRuntimeForTests, readRelaySyncRuntimeSnapshot } from "./sync-runtime-state";
import { OXMEM_TAG_VAULT } from "@/lib/nostr/relay/constants";
import {
  PAGINATION_TIMESTAMP_TIE_OVERFLOW,
  pullRevisionEventsFromRelay,
} from "./relay-revision-query";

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

describe("relay sync hardening", () => {
  let previousLocalStorage: Storage | undefined;

  beforeEach(() => {
    resetSyncCoordinatorForTests();
    resetMultiDeviceSyncForTests();
    resetRelaySyncRuntimeForTests();
    resetVaultKeySessionForTests();
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();
  });

  afterEach(() => {
    resetSyncCoordinatorForTests();
    resetMultiDeviceSyncForTests();
    resetRelayDecryptQuarantineForTests();
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("paginated pull retrieves all revisions under per-REQ cap", async () => {
    const relay = new MockNostrRelay({ reqEventCap: 5 });
    relay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `paginate-${randomUUID()}`;
      const storage = new IndexedDbVaultStorage(indexedDB, `paginate-${randomUUID()}`);
      const cursors = createTestSyncCursorStorage(indexedDB, `paginate-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `paginate-outbox-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;

      // Distinct timestamps so hard-cap pagination can reach an empty page.
      // Same-timestamp > cap incompleteness is covered in relay-revision-query tests.
      const baseTimestamp = Math.floor(Date.now() / 1000) - 120;
      const revisionIds: string[] = [];
      for (let index = 0; index < 15; index += 1) {
        const revision = createNoteRevision({
          noteId: randomUUID(),
          revisionId: randomUUID(),
          path: `notes/rev-${index}.md`,
          markdown: `body-${index}`,
          operation: "create",
          parentRevisionIds: [],
          timestamp: (baseTimestamp + index) * 1000,
        });
        revisionIds.push(revision.revisionId);
        const { event } = await buildSignedRevisionEvent({
          signer,
          authorPubkeyHex: pubkey,
          vaultId,
          revision,
          created_at: baseTimestamp + index,
        });
        relay.events.push(event);
      }

      const publisher: RelayPublisher = {
        async queryEvents(_relays, filter) {
          const page = queryMockRelayEvents(relay.events, [
            filter as Parameters<typeof queryMockRelayEvents>[1][0],
          ]);
          const cap = Math.min(
            typeof filter.limit === "number" ? filter.limit : page.length,
            relay.reqEventCap,
          );
          return page.slice(0, cap);
        },
        async publish() {
          return [];
        },
        destroy() {},
      };
      try {
        const settings = { version: 1 as const, syncEnabled: true, relayUrls: [relay.url] };
        const emptyVault = new IndexedDbVaultStorage(indexedDB, `paginate-empty-${randomUUID()}`);
        const pull = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings,
          storage: emptyVault,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
          relayQueryPageSize: 5,
        });
        expect(pull.ingested).toBe(15);
        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).toBe(true);
        for (let index = 0; index < 15; index += 1) {
          expect(await emptyVault.read(userId, `notes/rev-${index}.md`)).toBe(`body-${index}`);
        }
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  });

  test("timestamp tie overflow does not hydrate relay cursor", async () => {
    const relay = new MockNostrRelay();
    relay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `tie-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `tie-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `tie-outbox-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
      const storage = new IndexedDbVaultStorage(indexedDB, `tie-${randomUUID()}`);

      for (let index = 0; index < 8; index += 1) {
        const revision = createNoteRevision({
          noteId: randomUUID(),
          revisionId: randomUUID(),
          path: `tie-${index}.md`,
          markdown: `body-${index}`,
          operation: "create",
          parentRevisionIds: [],
          timestamp: 9_000_000 * 1000,
        });
        const { event } = await buildSignedRevisionEvent({
          signer,
          authorPubkeyHex: pubkey,
          vaultId,
          revision,
          created_at: 9_000_000,
        });
        relay.events.push(event);
      }

      const publisher: RelayPublisher = {
        async queryEvents(_relays, filter) {
          return queryMockRelayEvents(relay.events, [
            filter as Parameters<typeof queryMockRelayEvents>[1][0],
          ]);
        },
        async publish() {
          return [];
        },
        destroy() {},
      };

      await pullRevisionsFromRelaysWithCursors({
        userId,
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
        storage,
        vaultId,
        publisher,
        cursors,
        forceFullHistory: true,
        relayQueryPageSize: 5,
      });

      const cursor = await cursors.getCursor(userId, vaultId, relay.url);
      expect(cursor?.hydrated).not.toBe(true);

      const pull = await pullRevisionEventsFromRelay(
        publisher,
        relay.url,
        { authors: [pubkey], vaultId },
        { pageSize: 5 },
      );
      expect(pull.status).toBe("incomplete");
      if (pull.status === "incomplete") {
        expect(pull.error).toBe(PAGINATION_TIMESTAMP_TIE_OVERFLOW);
        expect(pull.completeness).toBe("incomplete_capped");
      }
    } finally {
      relay.stop();
    }
  });

  test("relay error does not advance cursor or mark hydrated", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const userId = `err-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `err-cursor-${randomUUID()}`);
    const outbox = createTestSyncOutboxStorage(indexedDB, `err-outbox-${randomUUID()}`);
    const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
    const storage = new IndexedDbVaultStorage(indexedDB, `err-${randomUUID()}`);
    const relayUrl = "ws://127.0.0.1:1";
    const publisher: RelayPublisher = {
      async queryEvents() {
        throw new Error("synthetic relay error");
      },
      async publish() {
        return [];
      },
      destroy() {},
    };
    await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId,
      publisher,
      cursors,
      forceFullHistory: true,
    });
    const cursor = await cursors.getCursor(userId, vaultId, relayUrl);
    expect(cursor).toBeNull();
  });

  test("decrypt failures block cursor advance and surface runtime count", async () => {
    const relay = new MockNostrRelay();
    relay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `decrypt-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `decrypt-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `decrypt-outbox-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
      const storage = new IndexedDbVaultStorage(indexedDB, `decrypt-${randomUUID()}`);

      const goodRevision = createNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        path: "good.md",
        markdown: "ok",
        operation: "create",
        parentRevisionIds: [],
      });
      const { event: goodEvent } = await buildSignedRevisionEvent({
        signer,
        authorPubkeyHex: pubkey,
        vaultId,
        revision: goodRevision,
        created_at: 1_700_000_100,
      });
      const badEvent = await signer.signEvent({
        kind: goodEvent.kind,
        created_at: 1_700_000_050,
        tags: goodEvent.tags,
        content: "not-valid-nip44-ciphertext",
      });
      relay.events.push(badEvent, goodEvent);

      const publisher = createSimplePoolPublisher({ relayUrls: [relay.url], signer });
      try {
        await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
        });
        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).toBe(true);
        expect(cursor?.lastSeenCreatedAt).toBe(1_700_000_049);
        expect(readRelaySyncRuntimeSnapshot().decryptFailureCount).toBe(1);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  });

  test("late-published offline edit is picked up incrementally without waiting 24h", async () => {
    const harness = startMultiDeviceHarness();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const userId = `late-${randomUUID()}`;
    try {
      const deviceA = await createHarnessDevice({
        label: "a",
        userId,
        signer,
        relayUrls: harness.relayUrls(),
      });
      const deviceB = await createHarnessDevice({
        label: "b",
        userId,
        signer,
        relayUrls: harness.relayUrls(),
      });

      const { writeNoteAndSync } = await import("./test/multi-device-harness");
      await writeNoteAndSync(deviceA, "late.md", "initial");
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "late.md")).toBe("initial");

      await withIsolatedDeviceDriver(deviceA, async () => {
        const head = await deviceA.storage.getNoteHead(deviceA.userId, "late.md");
        const offlineRevision = createNoteRevision({
          noteId: head!.noteId,
          revisionId: randomUUID(),
          path: "late.md",
          markdown: "offline edit",
          operation: "update",
          parentRevisionIds: head!.currentRevisionId ? [head!.currentRevisionId] : [],
          timestamp: Date.now() - 6 * 60_000,
        });
        const { event } = await buildSignedRevisionEvent({
          signer,
          authorPubkeyHex: pubkey,
          vaultId: deviceA.vaultId,
          revision: offlineRevision,
          created_at: Math.floor(Date.now() / 1000),
        });
        expect(
          event.tags.some((tag) => tag[0] === OXMEM_TAG_VAULT && tag[1] === deviceA.vaultId),
        ).toBe(true);
        harness.relay.events.push(event);
      });

      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "late.md")).toBe("offline edit");
    } finally {
      harness.stop();
    }
  });
});