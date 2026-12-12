/**
 * Wave 2 / P1-1 regression: incomplete or truncated relay syncs must never be
 * reported as successful (no cursor/hydration advance, no lastSyncedAt, no
 * reconcile checkpoint).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import type { Event } from "nostr-tools";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay, queryMockRelayEvents } from "@/lib/nostr/test/mock-relay";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { createSimplePoolPublisher, type RelayPublisher } from "./relay-publisher";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import { resetRelayDecryptQuarantineForTests } from "./relay-decrypt-quarantine";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import {
  pullRevisionsFromRelaysWithCursors,
  resetMultiDeviceSyncForTests,
  runRelaySyncCycle,
} from "./multi-device-sync";
import {
  PAGINATION_TIMESTAMP_TIE_OVERFLOW,
  pullRevisionEventsFromRelay,
} from "./relay-revision-query";
import {
  readRelaySyncRuntimeSnapshot,
  resetRelaySyncRuntimeForTests,
} from "./sync-runtime-state";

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

async function seedRevisionOnRelay(input: {
  relay: MockNostrRelay;
  signer: MemoryNostrSigner;
  pubkey: string;
  vaultId: string;
  path: string;
  createdAt: number;
}): Promise<void> {
  const revision = createNoteRevision({
    noteId: randomUUID(),
    revisionId: randomUUID(),
    path: input.path,
    markdown: input.path,
    operation: "create",
    parentRevisionIds: [],
    timestamp: input.createdAt * 1000,
  });
  const { event } = await buildSignedRevisionEvent({
    signer: input.signer,
    authorPubkeyHex: input.pubkey,
    vaultId: input.vaultId,
    revision,
    created_at: input.createdAt,
  });
  input.relay.events.push(event);
}

describe("relay sync completeness (P1-1)", () => {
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
    resetRelaySyncRuntimeForTests();
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("1. premature relay closure before EOSE is incomplete and does not advance checkpoints", async () => {
    const relay = new MockNostrRelay();
    relay.reqCloseMode = "close_without_eose";
    relay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `premature-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `premature-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `premature-outbox-${randomUUID()}`);
      const storage = new IndexedDbVaultStorage(indexedDB, `premature-vault-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
      await seedRevisionOnRelay({
        relay,
        signer,
        pubkey,
        vaultId,
        path: "premature.md",
        createdAt: 1_700_000_001,
      });

      const publisher = createSimplePoolPublisher({ relayUrls: [relay.url], signer });
      try {
        const page = await publisher.queryEventsPage!(relay.url, {
          kinds: [78],
          authors: [pubkey],
        }, { pageTimeoutMs: 2_000 });
        expect(page.status).toBe("error");
        if (page.status === "error") {
          expect(page.error).toBe("relay_closed_before_eose");
        }

        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 50, pageTimeoutMs: 2_000 },
        );
        expect(pull.status).toBe("error");

        const result = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
          relayPageTimeoutMs: 2_000,
        });
        expect(result.complete).toBe(false);
        expect(result.incompleteRelays.length).toBe(1);

        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).not.toBe(true);
        const meta = await cursors.getReconcileMeta(userId, vaultId);
        expect(meta?.lastFullReconciliationAt ?? 0).toBe(0);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  });

  test("2. missing EOSE (timeout) is incomplete and does not advance lastSyncedAt", async () => {
    const relay = new MockNostrRelay();
    relay.reqCloseMode = "hang";
    relay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `eose-timeout-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `eose-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `eose-outbox-${randomUUID()}`);
      const storage = new IndexedDbVaultStorage(indexedDB, `eose-vault-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
      await seedRevisionOnRelay({
        relay,
        signer,
        pubkey,
        vaultId,
        path: "hang.md",
        createdAt: 1_700_000_002,
      });

      const publisher = createSimplePoolPublisher({ relayUrls: [relay.url], signer });
      try {
        const page = await publisher.queryEventsPage!(
          relay.url,
          { kinds: [78], authors: [pubkey] },
          { pageTimeoutMs: 80 },
        );
        expect(page.status).toBe("timeout");
        if (page.status === "timeout") {
          expect(page.error).toBe("relay_eose_timeout");
        }
      } finally {
        publisher.destroy();
      }

      await runRelaySyncCycle({
        userId,
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
        storage,
        cursors,
        outbox,
        forceFullHistory: true,
        relayPageTimeoutMs: 80,
      });

      const snapshot = readRelaySyncRuntimeSnapshot();
      expect(snapshot.lastSyncedAt).toBeNull();
      expect(snapshot.phase).toBe("error");
      expect(snapshot.lastError).toBeTruthy();

      const cursor = await cursors.getCursor(userId, vaultId, relay.url);
      expect(cursor?.hydrated).not.toBe(true);
    } finally {
      relay.stop();
    }
  }, 15_000);

  test("3. relay page-cap truncation paginates; unresolvable truncation stays incomplete", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `paginate-${randomUUID()}`;
    const relayUrl = "ws://mock-cap";

    const rows = Array.from({ length: 12 }, (_, index) => ({
      createdAt: 5_000 + index,
      path: `page-${index}.md`,
    }));
    const events: Event[] = [];
    for (const row of rows) {
      const revision = createNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        path: row.path,
        markdown: row.path,
        operation: "create",
        parentRevisionIds: [],
        timestamp: row.createdAt * 1000,
      });
      const { event } = await buildSignedRevisionEvent({
        signer,
        authorPubkeyHex: pubkey,
        vaultId,
        revision,
        created_at: row.createdAt,
      });
      events.push(event);
    }

    const completePublisher: RelayPublisher = {
      async queryEvents(_relays, filter) {
        const page = queryMockRelayEvents(events, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
        const cap = Math.min(typeof filter.limit === "number" ? filter.limit : page.length, 5);
        return page.slice(0, cap);
      },
      async queryEventsPage(_relayUrl, filter) {
        const page = queryMockRelayEvents(events, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
        const cap = Math.min(typeof filter.limit === "number" ? filter.limit : page.length, 5);
        return { status: "complete", events: page.slice(0, cap) };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };

    const full = await pullRevisionEventsFromRelay(
      completePublisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 5 },
    );
    expect(full.status).toBe("complete");
    expect(full.events).toHaveLength(12);

    // Mid-pagination timeout must not report complete.
    let pages = 0;
    const timeoutMidPage: RelayPublisher = {
      async queryEvents() {
        return [];
      },
      async queryEventsPage(_relayUrl, filter) {
        pages += 1;
        if (pages === 1) {
          const page = queryMockRelayEvents(events, [
            filter as Parameters<typeof queryMockRelayEvents>[1][0],
          ]);
          return { status: "complete", events: page.slice(0, 5) };
        }
        return { status: "timeout", events: [], error: "relay_eose_timeout" };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };
    const timedOut = await pullRevisionEventsFromRelay(
      timeoutMidPage,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 5 },
    );
    expect(timedOut.status).toBe("timeout");

    const overflowRows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 3_000,
      path: `tie-${index}.md`,
    }));
    const overflowEvents: Event[] = [];
    for (const row of overflowRows) {
      const revision = createNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        path: row.path,
        markdown: row.path,
        operation: "create",
        parentRevisionIds: [],
        timestamp: row.createdAt * 1000,
      });
      const { event } = await buildSignedRevisionEvent({
        signer,
        authorPubkeyHex: pubkey,
        vaultId,
        revision,
        created_at: row.createdAt,
      });
      overflowEvents.push(event);
    }
    const overflowPublisher: RelayPublisher = {
      async queryEvents(_relays, filter) {
        return queryMockRelayEvents(overflowEvents, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
      },
      async queryEventsPage(_relayUrl, filter) {
        const page = queryMockRelayEvents(overflowEvents, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
        return { status: "complete", events: page };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };
    const overflow = await pullRevisionEventsFromRelay(
      overflowPublisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 5 },
    );
    expect(overflow.status).toBe("incomplete");
    if (overflow.status === "incomplete") {
      expect(overflow.error).toBe(PAGINATION_TIMESTAMP_TIE_OVERFLOW);
      expect(overflow.completeness).toBe("incomplete_capped");
    }

    const userId = `trunc-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `trunc-cursor-${randomUUID()}`);
    const outbox = createTestSyncOutboxStorage(indexedDB, `trunc-outbox-${randomUUID()}`);
    const storage = new IndexedDbVaultStorage(indexedDB, `trunc-vault-${randomUUID()}`);
    const reconciledVaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;
    const tiedForVault: Event[] = [];
    for (let index = 0; index < 8; index += 1) {
      const revision = createNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        path: `v-tie-${index}.md`,
        markdown: `body-${index}`,
        operation: "create",
        parentRevisionIds: [],
        timestamp: 9_000_000 * 1000,
      });
      const { event } = await buildSignedRevisionEvent({
        signer,
        authorPubkeyHex: pubkey,
        vaultId: reconciledVaultId,
        revision,
        created_at: 9_000_000,
      });
      tiedForVault.push(event);
    }
    const vaultOverflowPublisher: RelayPublisher = {
      async queryEvents(_relays, filter) {
        return queryMockRelayEvents(tiedForVault, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
      },
      async queryEventsPage(_relayUrl, filter) {
        const page = queryMockRelayEvents(tiedForVault, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
        return { status: "complete", events: page };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };

    const pull = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId: reconciledVaultId,
      publisher: vaultOverflowPublisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 5,
    });
    expect(pull.complete).toBe(false);
    const cursor = await cursors.getCursor(userId, reconciledVaultId, relayUrl);
    expect(cursor?.hydrated).not.toBe(true);
    const meta = await cursors.getReconcileMeta(userId, reconciledVaultId);
    expect(meta?.lastFullReconciliationAt ?? 0).toBe(0);
  });

  test("4. incomplete multi-relay hydration never reports success or advances checkpoints", async () => {
    const goodRelay = new MockNostrRelay();
    const badRelay = new MockNostrRelay();
    badRelay.reqCloseMode = "drop_socket";
    goodRelay.start();
    badRelay.start();
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const pubkey = getPublicKey(secret);
      const userId = `hydrate-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `hydrate-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `hydrate-outbox-${randomUUID()}`);
      const storage = new IndexedDbVaultStorage(indexedDB, `hydrate-vault-${randomUUID()}`);
      const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;

      await seedRevisionOnRelay({
        relay: goodRelay,
        signer,
        pubkey,
        vaultId,
        path: "good.md",
        createdAt: 1_700_000_010,
      });
      await seedRevisionOnRelay({
        relay: badRelay,
        signer,
        pubkey,
        vaultId,
        path: "bad.md",
        createdAt: 1_700_000_011,
      });

      const cycle = await runRelaySyncCycle({
        userId,
        signer,
        settings: {
          version: 1,
          syncEnabled: true,
          relayUrls: [goodRelay.url, badRelay.url],
        },
        storage,
        cursors,
        outbox,
        forceFullHistory: true,
        relayPageTimeoutMs: 2_000,
      });

      expect(cycle.syncComplete).toBe(false);
      const snapshot = readRelaySyncRuntimeSnapshot();
      expect(snapshot.lastSyncedAt).toBeNull();
      expect(snapshot.phase).toBe("error");
      expect(snapshot.lastError).toMatch(/incomplete|eose|closed|relay/i);

      const badCursor = await cursors.getCursor(userId, vaultId, badRelay.url);
      expect(badCursor?.hydrated).not.toBe(true);
      const meta = await cursors.getReconcileMeta(userId, vaultId);
      expect(meta?.lastFullReconciliationAt ?? 0).toBe(0);

      resetRelaySyncRuntimeForTests();
      resetMultiDeviceSyncForTests();
      const okCycle = await runRelaySyncCycle({
        userId,
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: [goodRelay.url] },
        storage,
        cursors,
        outbox,
        forceFullHistory: true,
        relayPageTimeoutMs: 2_000,
      });
      expect(okCycle.syncComplete).toBe(true);
      expect(readRelaySyncRuntimeSnapshot().lastSyncedAt).not.toBeNull();
      expect((await cursors.getCursor(userId, vaultId, goodRelay.url))?.hydrated).toBe(true);
    } finally {
      goodRelay.stop();
      badRelay.stop();
    }
  }, 30_000);

  test("5. multi-relay partial hard-cap never marks sync complete", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const userId = `partial-cap-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(
      indexedDB,
      `partial-cap-cursor-${randomUUID()}`,
    );
    const outbox = createTestSyncOutboxStorage(
      indexedDB,
      `partial-cap-outbox-${randomUUID()}`,
    );
    const storage = new IndexedDbVaultStorage(
      indexedDB,
      `partial-cap-vault-${randomUUID()}`,
    );
    const vaultId = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;

    const tieTs = 1_700_000_100;
    const cappedEvents: Event[] = [];
    for (let index = 0; index < 6; index += 1) {
      const revision = createNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        path: `cap-${index}.md`,
        markdown: `body-${index}`,
        operation: "create",
        parentRevisionIds: [],
        timestamp: tieTs * 1000,
      });
      const { event } = await buildSignedRevisionEvent({
        signer,
        authorPubkeyHex: pubkey,
        vaultId,
        revision,
        created_at: tieTs,
      });
      cappedEvents.push(event);
    }
    const openRevision = createNoteRevision({
      noteId: randomUUID(),
      revisionId: randomUUID(),
      path: "open.md",
      markdown: "open",
      operation: "create",
      parentRevisionIds: [],
      timestamp: (tieTs - 10) * 1000,
    });
    const { event: openEvent } = await buildSignedRevisionEvent({
      signer,
      authorPubkeyHex: pubkey,
      vaultId,
      revision: openRevision,
      created_at: tieTs - 10,
    });

    const cappedUrl = "ws://mock-capped";
    const openUrl = "ws://mock-open";
    const publisher: RelayPublisher = {
      async queryEvents() {
        return [];
      },
      async queryEventsPage(relayUrl, filter) {
        const source = relayUrl === cappedUrl ? cappedEvents : [openEvent];
        const page = queryMockRelayEvents(source, [
          filter as Parameters<typeof queryMockRelayEvents>[1][0],
        ]);
        const requested =
          typeof filter.limit === "number" ? filter.limit : page.length;
        if (relayUrl === cappedUrl) {
          const cap = 3;
          const sliced = page.slice(0, Math.min(requested, cap));
          const truncated = sliced.length === cap && page.length > cap;
          return {
            status: "complete" as const,
            events: sliced,
            ...(truncated ? { truncated: true } : {}),
          };
        }
        return { status: "complete" as const, events: page };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };

    const pull = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: {
        version: 1,
        syncEnabled: true,
        relayUrls: [cappedUrl, openUrl],
      },
      storage,
      vaultId,
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 10,
    });

    expect(pull.complete).toBe(false);
    expect(pull.incompleteRelays.some((row) => row.relayUrl === cappedUrl)).toBe(
      true,
    );
    expect((await cursors.getCursor(userId, vaultId, cappedUrl))?.hydrated).not.toBe(
      true,
    );
    const meta = await cursors.getReconcileMeta(userId, vaultId);
    expect(meta?.lastFullReconciliationAt ?? 0).toBe(0);
  });
});
