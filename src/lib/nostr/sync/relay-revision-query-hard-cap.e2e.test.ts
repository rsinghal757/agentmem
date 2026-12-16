/**
 * Item 6 regression: real `queryEventsPage` path against a local WebSocket
 * relay with a silent/hard REQ cap. Must not report `complete` (or advance a
 * complete-sync watermark) when same-timestamp ties are cut by the cap.
 */
import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { Event } from "nostr-tools";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  createSimplePoolPublisher,
} from "./relay-publisher";
import {
  PAGINATION_RELAY_HARD_CAP,
  PAGINATION_UNVERIFIED_AMBIGUOUS,
  pullRevisionEventsFromRelay,
} from "./relay-revision-query";
import { pullRevisionsFromRelaysWithCursors } from "./multi-device-sync";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import {
  clearRelayNip11CacheForTests,
  setInjectedRelayMaxLimitForTests,
} from "./relay-nip11";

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

describe("Item 6 real queryEventsPage hard-cap (local WebSocket)", () => {
  test("Scenario A: 8 same-timestamp events under cap 5 must not report complete", async () => {
    const relay = new MockNostrRelay({ reqEventCap: 5 });
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `hardcap-a-${crypto.randomUUID()}`;
    try {
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId,
        rows: Array.from({ length: 8 }, (_, index) => ({
          createdAt: 9_000,
          path: `same-ts-${index}.md`,
        })),
      });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      try {
        const page = await publisher.queryEventsPage!(
          relay.url,
          {
            kinds: [78],
            authors: [pubkey],
            limit: 10,
            ["#k"]: [vaultId],
          },
          { pageTimeoutMs: 3_000 },
        );
        expect(page.status).toBe("complete");
        if (page.status === "complete") {
          expect(page.events.length).toBe(5);
          expect(page.truncated).toBe(true);
        }

        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 10, pageTimeoutMs: 3_000 },
        );
        expect(pull.status).toBe("incomplete");
        if (pull.status === "incomplete") {
          expect(pull.error).toBe(PAGINATION_RELAY_HARD_CAP);
          expect(pull.completeness).toBe("incomplete_capped");
        }
        expect(pull.events.length).toBeLessThan(8);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  }, 20_000);

  test("Scenario B: timestamp tie at page boundary under cap 5 must not report complete", async () => {
    const relay = new MockNostrRelay({ reqEventCap: 5 });
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `hardcap-b-${crypto.randomUUID()}`;
    try {
      // 15 events: 3 @ 3000, 8 @ 2000 (tie at boundary), 4 @ 1000
      const rows: { createdAt: number; path: string }[] = [];
      for (let index = 0; index < 3; index += 1) {
        rows.push({ createdAt: 3_000, path: `hi-${index}.md` });
      }
      for (let index = 0; index < 8; index += 1) {
        rows.push({ createdAt: 2_000, path: `mid-${index}.md` });
      }
      for (let index = 0; index < 4; index += 1) {
        rows.push({ createdAt: 1_000, path: `lo-${index}.md` });
      }
      const events = await seedEvents({ signer, pubkey, vaultId, rows });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      try {
        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 10, pageTimeoutMs: 3_000 },
        );
        expect(pull.status).toBe("incomplete");
        if (pull.status === "incomplete") {
          expect(pull.error).toBe(PAGINATION_RELAY_HARD_CAP);
          expect(pull.completeness).toBe("incomplete_capped");
        }
        expect(pull.events.length).toBeLessThan(15);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  }, 20_000);

  test("Scenario C: normal small vault with distinct timestamps still completes", async () => {
    const relay = new MockNostrRelay();
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `hardcap-c-${crypto.randomUUID()}`;
    try {
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId,
        rows: [
          { createdAt: 3_000, path: "a.md" },
          { createdAt: 2_000, path: "b.md" },
          { createdAt: 1_000, path: "c.md" },
        ],
      });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      try {
        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 10, pageTimeoutMs: 3_000 },
        );
        expect(pull.status).toBe("complete");
        expect(pull.events).toHaveLength(3);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  }, 20_000);

  test("Scenario C (15-step style): distinct timestamps under soft page size still complete", async () => {
    const relay = new MockNostrRelay();
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `hardcap-c15-${crypto.randomUUID()}`;
    try {
      const rows = Array.from({ length: 15 }, (_, index) => ({
        createdAt: 10_000 - index,
        path: `step-${index}.md`,
      }));
      const events = await seedEvents({ signer, pubkey, vaultId, rows });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      try {
        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 5, pageTimeoutMs: 3_000 },
        );
        expect(pull.status).toBe("complete");
        expect(pull.events).toHaveLength(15);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  }, 30_000);

  test("real WS: silent cap of 1 with multiple same-ts → unverified_ambiguous, no watermark", async () => {
    const relay = new MockNostrRelay({
      reqEventCap: 1,
      silentCapWithoutNotice: true,
      nip11MaxLimit: null,
    });
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `silent-cap1-${crypto.randomUUID()}`;
    const userId = `silent-cap1-${crypto.randomUUID()}`;
    try {
      clearRelayNip11CacheForTests();
      setInjectedRelayMaxLimitForTests(relay.url, null);
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId,
        rows: Array.from({ length: 3 }, (_, index) => ({
          createdAt: 9_000,
          path: `cap1-${index}.md`,
        })),
      });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      const cursors = createTestSyncCursorStorage(
        indexedDB,
        `cap1-cursor-${crypto.randomUUID()}`,
      );
      const storage = new IndexedDbVaultStorage(
        indexedDB,
        `cap1-vault-${crypto.randomUUID()}`,
      );
      try {
        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 200, pageTimeoutMs: 3_000, skipNip11Lookup: true },
        );
        expect(pull.status).toBe("incomplete");
        if (pull.status === "incomplete") {
          expect(pull.completeness).toBe("unverified_ambiguous");
          expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
        }
        expect(pull.events.length).toBeLessThan(3);

        setInjectedRelayMaxLimitForTests(relay.url, null);
        const synced = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
          relayQueryPageSize: 200,
          relayPageTimeoutMs: 3_000,
        });
        expect(synced.complete).toBe(false);
        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).not.toBe(true);
      } finally {
        publisher.destroy();
      }
    } finally {
      clearRelayNip11CacheForTests();
      relay.stop();
    }
  }, 20_000);

  test("real WS: silent cap of 200 with 201 same-ts → unverified_ambiguous, no watermark", async () => {
    const relay = new MockNostrRelay({
      reqEventCap: 200,
      silentCapWithoutNotice: true,
      nip11MaxLimit: null,
    });
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `silent-cap200-${crypto.randomUUID()}`;
    const userId = `silent-cap200-${crypto.randomUUID()}`;
    try {
      clearRelayNip11CacheForTests();
      setInjectedRelayMaxLimitForTests(relay.url, null);
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId,
        rows: Array.from({ length: 201 }, (_, index) => ({
          createdAt: 9_000,
          path: `cap200-${index}.md`,
        })),
      });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      const cursors = createTestSyncCursorStorage(
        indexedDB,
        `cap200-cursor-${crypto.randomUUID()}`,
      );
      const storage = new IndexedDbVaultStorage(
        indexedDB,
        `cap200-vault-${crypto.randomUUID()}`,
      );
      try {
        const pull = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 200, pageTimeoutMs: 5_000, skipNip11Lookup: true },
        );
        expect(pull.status).toBe("incomplete");
        if (pull.status === "incomplete") {
          expect(pull.completeness).toBe("unverified_ambiguous");
          expect(pull.error).toBe(PAGINATION_UNVERIFIED_AMBIGUOUS);
        }
        expect(pull.events.length).toBe(200);
        expect(pull.events.length).toBeLessThan(201);

        setInjectedRelayMaxLimitForTests(relay.url, null);
        const synced = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
          relayQueryPageSize: 200,
          relayPageTimeoutMs: 5_000,
        });
        expect(synced.complete).toBe(false);
        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).not.toBe(true);
      } finally {
        publisher.destroy();
      }
    } finally {
      clearRelayNip11CacheForTests();
      relay.stop();
    }
  }, 40_000);

  test("uncapped relay: 2 same-second events complete on initial + incremental since pull", async () => {
    // Declare generous NIP-11 max_limit so same-second cardinality is
    // verified_complete (not soft-ambiguous).
    const relay = new MockNostrRelay({ nip11MaxLimit: 500 });
    relay.start();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const pubkey = getPublicKey(secret);
    const vaultId = `hardcap-uncapped-tie-${crypto.randomUUID()}`;
    const userId = `uncapped-tie-${crypto.randomUUID()}`;
    try {
      const events = await seedEvents({
        signer,
        pubkey,
        vaultId,
        rows: [
          { createdAt: 1_000, path: "old.md" },
          { createdAt: 5_000, path: "same-a.md" },
          { createdAt: 5_000, path: "same-b.md" },
        ],
      });
      relay.events.push(...events);

      const publisher = createSimplePoolPublisher({
        relayUrls: [relay.url],
        signer,
      });
      const cursors = createTestSyncCursorStorage(
        indexedDB,
        `uncapped-tie-cursor-${crypto.randomUUID()}`,
      );
      const storage = new IndexedDbVaultStorage(
        indexedDB,
        `uncapped-tie-vault-${crypto.randomUUID()}`,
      );
      try {
        const initial = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId },
          { pageSize: 200, pageTimeoutMs: 3_000 },
        );
        expect(initial.status).toBe("complete");
        expect(initial.events).toHaveLength(3);

        const incremental = await pullRevisionEventsFromRelay(
          publisher,
          relay.url,
          { authors: [pubkey], vaultId, since: 4_999 },
          { pageSize: 200, pageTimeoutMs: 3_000 },
        );
        expect(incremental.status).toBe("complete");
        expect(incremental.events).toHaveLength(2);
        expect(
          incremental.events.every((event) => event.created_at === 5_000),
        ).toBe(true);

        const synced = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          forceFullHistory: true,
          relayQueryPageSize: 200,
          relayPageTimeoutMs: 3_000,
        });
        expect(synced.complete).toBe(true);
        const cursor = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursor?.hydrated).toBe(true);
        expect(cursor?.lastSeenCreatedAt).toBe(5_000);

        const incrementalSync = await pullRevisionsFromRelaysWithCursors({
          userId,
          signer,
          settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
          storage,
          vaultId,
          publisher,
          cursors,
          relayQueryPageSize: 200,
          relayPageTimeoutMs: 3_000,
        });
        expect(incrementalSync.complete).toBe(true);
        const cursorAfter = await cursors.getCursor(userId, vaultId, relay.url);
        expect(cursorAfter?.hydrated).toBe(true);
        expect(cursorAfter?.lastSeenCreatedAt).toBe(5_000);
      } finally {
        publisher.destroy();
      }
    } finally {
      relay.stop();
    }
  }, 20_000);
});
