/**
 * Item 3 regression: NIP-11 max_limit awareness + L1 silent-cap ambiguity.
 * Never claim verified_complete / advance watermarks when events may be missing,
 * but keep soft ambiguous pulls reconciliation-eligible (no fatal hard-cap).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import type { Event } from "nostr-tools";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay, queryMockRelayEvents } from "@/lib/nostr/test/mock-relay";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import type { RelayPublisher } from "./relay-publisher";
import { createSimplePoolPublisher } from "./relay-publisher";
import {
  PAGINATION_RELAY_HARD_CAP,
  PAGINATION_UNVERIFIED_AMBIGUOUS,
  isVerifiedCompletePull,
  pullRevisionEventsFromRelay,
} from "./relay-revision-query";
import {
  clearRelayNip11CacheForTests,
  setInjectedRelayMaxLimitForTests,
  setNip11FetchForTests,
} from "./relay-nip11";
import {
  pullRevisionsFromRelaysWithCursors,
  resetMultiDeviceSyncForTests,
  runRelaySyncCycle,
} from "./multi-device-sync";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import {
  readRelaySyncRuntimeSnapshot,
  resetRelaySyncRuntimeForTests,
} from "./sync-runtime-state";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";

bindNostrPoolWebSocket(globalThis.WebSocket);

function silentCappedPublisher(
  events: Event[],
  reqCap: number,
  options?: { emitTruncated?: boolean },
): RelayPublisher {
  const emitTruncated = options?.emitTruncated ?? false;
  return {
    async queryEvents(_relays, filter) {
      const page = queryMockRelayEvents(events, [
        filter as Parameters<typeof queryMockRelayEvents>[1][0],
      ]);
      const cap = Math.min(
        typeof filter.limit === "number" ? filter.limit : page.length,
        reqCap,
      );
      return page.slice(0, cap);
    },
    async queryEventsPage(_relayUrl, filter) {
      const page = queryMockRelayEvents(events, [
        filter as Parameters<typeof queryMockRelayEvents>[1][0],
      ]);
      const requested =
        typeof filter.limit === "number" ? filter.limit : page.length;
      const cap = Math.min(requested, reqCap);
      const sliced = page.slice(0, cap);
      const truncated =
        emitTruncated &&
        Number.isFinite(reqCap) &&
        sliced.length === reqCap &&
        page.length > reqCap;
      return {
        status: "complete" as const,
        events: sliced,
        ...(truncated ? { truncated: true } : {}),
      };
    },
    async publish() {
      return [];
    },
    destroy() {},
  };
}

async function seedEvents(input: {
  signer: MemoryNostrSigner;
  pubkey: string;
  vaultId: string;
  rows: { createdAt: number; path: string }[];
}): Promise<Event[]> {
  const out: Event[] = [];
  for (const row of input.rows) {
    const revision = createNoteRevision({
      noteId: crypto.randomUUID(),
      revisionId: crypto.randomUUID(),
      path: row.path,
      markdown: row.path,
      operation: "create",
      parentRevisionIds: [],
      timestamp: row.createdAt * 1000,
    });
    const { event } = await buildSignedRevisionEvent({
      signer: input.signer,
      authorPubkeyHex: input.pubkey,
      vaultId: input.vaultId,
      revision,
      created_at: row.createdAt,
    });
    out.push(event);
  }
  return out;
}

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

describe("Item 3: silent relay-cap ambiguity + NIP-11 max_limit", () => {
  const vaultId = "vault-silent-cap";
  const relayUrl = "ws://mock-silent-cap";
  const secret = generateSecretKey();
  const signer = new MemoryNostrSigner(secret);
  const pubkey = getPublicKey(secret);
  let previousLocalStorage: Storage | undefined;

  beforeEach(() => {
    clearRelayNip11CacheForTests();
    resetSyncCoordinatorForTests();
    resetMultiDeviceSyncForTests();
    resetRelaySyncRuntimeForTests();
    resetVaultKeySessionForTests();
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();
  });

  afterEach(() => {
    clearRelayNip11CacheForTests();
    resetSyncCoordinatorForTests();
    resetMultiDeviceSyncForTests();
    resetRelaySyncRuntimeForTests();
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("NIP-11 max_limit=5 with 8 same-ts events → incomplete_capped, watermark NOT advanced", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `nip11-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    // Silent publisher (no truncated flag) — NIP-11 alone must detect the cap.
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });

    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 10, relayMaxLimit: 5, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("incomplete_capped");
      expect(pull.error).toBe(PAGINATION_RELAY_HARD_CAP);
    }
    expect(pull.events.length).toBeLessThan(8);

    const userId = `nip11-cap-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `nip11-cursor-${randomUUID()}`);
    const storage = new IndexedDbVaultStorage(indexedDB, `nip11-vault-${randomUUID()}`);
    setInjectedRelayMaxLimitForTests(relayUrl, 5);
    const synced = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId,
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 10,
    });
    expect(synced.complete).toBe(false);
    const cursor = await cursors.getCursor(userId, vaultId, relayUrl);
    expect(cursor?.hydrated).not.toBe(true);
  });

  test("NIP-11 detection via lookup: max_limit 5 marks capped and blocks watermark", async () => {
    setInjectedRelayMaxLimitForTests(relayUrl, 5);
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `lookup-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-nip11-lookup", rows });
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId: "vault-nip11-lookup" },
      { pageSize: 10 },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("incomplete_capped");
    }

    const userId = `nip11-lookup-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `lookup-cursor-${randomUUID()}`);
    const storage = new IndexedDbVaultStorage(indexedDB, `lookup-vault-${randomUUID()}`);
    // Re-inject for the sync helper's own pull (same relay URL).
    setInjectedRelayMaxLimitForTests(relayUrl, 5);
    const synced = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId: "vault-nip11-lookup",
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 10,
    });
    expect(synced.complete).toBe(false);
    const cursor = await cursors.getCursor(userId, "vault-nip11-lookup", relayUrl);
    expect(cursor?.hydrated).not.toBe(true);
  });

  test("L1 silent-cap (no NIP-11, no NOTICE): unverified_ambiguous, never verified_complete", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `l1-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-l1", rows });
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });

    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-l1-silent",
      { authors: [pubkey], vaultId: "vault-l1" },
      { pageSize: 10, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
      expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
    }
    expect(pull.events.length).toBe(5);
    expect(pull.events.every((event) => event.created_at === 9_000)).toBe(true);
  });

  test("silent cap of 1 with multiple same-ts events → unverified_ambiguous (never verified_complete)", async () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({
      createdAt: 9_000,
      path: `cap1-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-cap1", rows });
    const publisher = silentCappedPublisher(events, 1, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-cap1",
      { authors: [pubkey], vaultId: "vault-cap1" },
      { pageSize: 200, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
      expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
    }
    expect(pull.events.length).toBe(1);
    expect(pull.events.length).toBeLessThan(3);
  });

  test("silent cap of 1 still retrieves older distinct timestamps without verifying complete", async () => {
    const rows = [300, 200, 100].map((createdAt) => ({
      createdAt,
      path: `cap1-older-${createdAt}.md`,
    }));
    const events = await seedEvents({
      signer,
      pubkey,
      vaultId: "vault-cap1-older",
      rows,
    });
    const publisher = silentCappedPublisher(events, 1, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-cap1-older",
      { authors: [pubkey], vaultId: "vault-cap1-older" },
      { pageSize: 200, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
      expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
    }
    expect(isVerifiedCompletePull(pull)).toBe(false);
    expect(pull.events.map((event) => event.created_at).sort((a, b) => b - a)).toEqual([
      300, 200, 100,
    ]);
  });

  test("silent cap of 5 with 8 same-ts events → unverified_ambiguous", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `cap5-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-cap5", rows });
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-cap5",
      { authors: [pubkey], vaultId: "vault-cap5" },
      { pageSize: 10, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
    }
    expect(pull.events.length).toBe(5);
  });

  test("silent cap of 200 (= default pageSize) with 201 same-ts → unverified_ambiguous", async () => {
    const rows = Array.from({ length: 201 }, (_, index) => ({
      createdAt: 9_000,
      path: `cap200-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-cap200", rows });
    const publisher = silentCappedPublisher(events, 200, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-cap200",
      { authors: [pubkey], vaultId: "vault-cap200" },
      { pageSize: 200, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
      expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
    }
    expect(pull.events.length).toBe(200);
    expect(pull.events.length).toBeLessThan(201);
  });

  test("unknown NIP-11 + no truncation NOTICE: empty-below-boundary must not verify complete", async () => {
    // 8 same-ts under silent cap 5; after collecting 5, until T-1 is empty.
    // That empty page must not upgrade the pull to verified_complete.
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `empty-below-${index}.md`,
    }));
    const events = await seedEvents({
      signer,
      pubkey,
      vaultId: "vault-empty-below",
      rows,
    });
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-empty-below",
      { authors: [pubkey], vaultId: "vault-empty-below" },
      { pageSize: 10, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.completeness).toBe("unverified_ambiguous");
    }
    expect(isVerifiedCompletePull(pull)).toBe(false);
  });

  test("L1 soft ambiguous: watermark NOT advanced, reconciliation stays eligible, no fatal phase", async () => {
    const relay = new MockNostrRelay({
      reqEventCap: 5,
      silentCapWithoutNotice: true,
      nip11MaxLimit: null,
    });
    relay.start();
    try {
      const userId = `soft-l1-${randomUUID()}`;
      const cursors = createTestSyncCursorStorage(indexedDB, `soft-cursor-${randomUUID()}`);
      const outbox = createTestSyncOutboxStorage(indexedDB, `soft-outbox-${randomUUID()}`);
      const storage = new IndexedDbVaultStorage(indexedDB, `soft-vault-${randomUUID()}`);
      const vault = (await reconcileSyncVaultIdentity({ userId, outbox, signer }))!;

      const rows = Array.from({ length: 8 }, (_, index) => ({
        createdAt: 9_000,
        path: `soft-${index}.md`,
      }));
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId: vault,
        rows,
      });
      relay.events.push(...events);

      // Force unknown max_limit even if HTTP NIP-11 responds without a field.
      setInjectedRelayMaxLimitForTests(relay.url, null);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      try {
        const synced = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId: vault,
          publisher,
          cursors,
          forceFullHistory: true,
          relayQueryPageSize: 10,
          relayPageTimeoutMs: 3_000,
        });
        expect(synced.complete).toBe(false);
        expect(
          synced.incompleteRelays.some(
            (row) => row.completeness === "unverified_ambiguous",
          ),
        ).toBe(true);
        const cursor = await cursors.getCursor(userId, vault, relay.url);
        expect(cursor?.hydrated).not.toBe(true);

        const meta = await cursors.getReconcileMeta(userId, vault);
        expect(meta?.lastFullReconciliationAt ?? null).toBeNull();
      } finally {
        publisher.destroy();
      }

      // Re-inject after publisher work (cache key is stable per relay URL).
      setInjectedRelayMaxLimitForTests(relay.url, null);
      await runRelaySyncCycle({
        userId,
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
        storage,
        cursors,
        outbox,
        forceFullHistory: true,
        relayQueryPageSize: 10,
        relayPageTimeoutMs: 3_000,
      });
      // Soft ambiguous must not flip the runtime into a fatal error phase,
      // and must surface ambiguous completeness in sync status.
      const snapshot = readRelaySyncRuntimeSnapshot();
      expect(snapshot.phase).not.toBe("error");
      expect(snapshot.lastSyncedAt).toBeNull();
      expect(snapshot.completenessAmbiguous).toBe(true);
    } finally {
      relay.stop();
    }
  }, 30_000);

  test("ambiguous pull does not advance persisted watermarks (force-full + incremental)", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `wm-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-wm", rows });
    const publisher = silentCappedPublisher(events, 5, { emitTruncated: false });
    const userId = `wm-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `wm-cursor-${randomUUID()}`);
    const storage = new IndexedDbVaultStorage(indexedDB, `wm-vault-${randomUUID()}`);

    const synced = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId: "vault-wm",
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 10,
    });
    expect(synced.complete).toBe(false);
    expect(
      synced.incompleteRelays.some((row) => row.completeness === "unverified_ambiguous"),
    ).toBe(true);
    const cursor = await cursors.getCursor(userId, "vault-wm", relayUrl);
    expect(cursor?.hydrated).not.toBe(true);
    expect(cursor?.lastSeenCreatedAt ?? 0).toBe(0);

    // Partial events remain usable / ingestible.
    expect(synced.ingested).toBeGreaterThan(0);

    const again = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId: "vault-wm",
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 10,
    });
    expect(again.complete).toBe(false);
    const cursorAfter = await cursors.getCursor(userId, "vault-wm", relayUrl);
    expect(cursorAfter?.hydrated).not.toBe(true);
  });

  test("uncapped relay with 2 same-second edits + NIP-11 headroom → verified_complete", async () => {
    setInjectedRelayMaxLimitForTests(relayUrl, 500);
    const rows = [
      { createdAt: 5_000, path: "same-a.md" },
      { createdAt: 5_000, path: "same-b.md" },
    ];
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-uncapped", rows });
    const publisher = silentCappedPublisher(events, Number.POSITIVE_INFINITY, {
      emitTruncated: false,
    });
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId: "vault-uncapped" },
      { pageSize: 200 },
    );
    expect(pull.status).toBe("complete");
    if (pull.status === "complete") {
      expect(pull.completeness).toBe("verified_complete");
    }
    expect(pull.events).toHaveLength(2);

    const userId = `uncapped-${randomUUID()}`;
    const cursors = createTestSyncCursorStorage(indexedDB, `uncapped-cursor-${randomUUID()}`);
    const storage = new IndexedDbVaultStorage(indexedDB, `uncapped-vault-${randomUUID()}`);
    setInjectedRelayMaxLimitForTests(relayUrl, 500);
    const synced = await pullRevisionsFromRelaysWithCursors({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relayUrl] },
      storage,
      vaultId: "vault-uncapped",
      publisher,
      cursors,
      forceFullHistory: true,
      relayQueryPageSize: 200,
    });
    expect(synced.complete).toBe(true);
    const cursor = await cursors.getCursor(userId, "vault-uncapped", relayUrl);
    expect(cursor?.hydrated).toBe(true);
  });

  test("NIP-11 fetch failure falls back gracefully (does not throw)", async () => {
    setNip11FetchForTests(async () => {
      throw new Error("network down");
    });
    const rows = [
      { createdAt: 1_000, path: "a.md" },
      { createdAt: 2_000, path: "b.md" },
    ];
    const events = await seedEvents({ signer, pubkey, vaultId: "vault-fallback", rows });
    const publisher = silentCappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      "ws://mock-nip11-down",
      { authors: [pubkey], vaultId: "vault-fallback" },
      { pageSize: 200 },
    );
    expect(pull.status).toBe("complete");
    if (pull.status === "complete") {
      expect(pull.completeness).toBe("verified_complete");
    }
  });
});
