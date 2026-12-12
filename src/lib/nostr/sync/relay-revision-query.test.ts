import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { queryMockRelayEvents } from "@/lib/nostr/test/mock-relay";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import type { Event } from "nostr-tools";
import type { RelayPublisher } from "./relay-publisher";
import {
  PAGINATION_MAX_PAGES,
  PAGINATION_RELAY_HARD_CAP,
  PAGINATION_TIMESTAMP_TIE_OVERFLOW,
  pullRevisionEventsFromRelay,
} from "./relay-revision-query";
import { clearRelayNip11CacheForTests } from "./relay-nip11";

function cappedPublisher(events: Event[], reqCap: number): RelayPublisher {
  return {
    async queryEvents(_relays, filter) {
      const page = queryMockRelayEvents(events, [filter as Parameters<typeof queryMockRelayEvents>[1][0]]);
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

describe("pullRevisionEventsFromRelay pagination boundaries", () => {
  const vaultId = "vault-pagination";
  const relayUrl = "ws://mock";
  const secret = generateSecretKey();
  const signer = new MemoryNostrSigner(secret);
  const pubkey = getPublicKey(secret);

  beforeEach(() => {
    clearRelayNip11CacheForTests();
  });
  afterEach(() => {
    clearRelayNip11CacheForTests();
  });

  test("retrieves all events when a timestamp tie splits across pages (< limit at boundary)", async () => {
    const rows: { createdAt: number; path: string }[] = [];
    for (let index = 0; index < 4; index += 1) {
      rows.push({ createdAt: 3_000, path: `hi-${index}.md` });
    }
    for (let index = 0; index < 3; index += 1) {
      rows.push({ createdAt: 2_000, path: `mid-${index}.md` });
    }
    for (let index = 0; index < 3; index += 1) {
      rows.push({ createdAt: 1_000, path: `lo-${index}.md` });
    }
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 5, relayMaxLimit: 500, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("complete");
    if (pull.status === "complete") {
      expect(pull.completeness).toBe("verified_complete");
    }
    expect(pull.events).toHaveLength(10);
  });

  test("errors when more than limit events share the same created_at", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 3_000,
      path: `tie-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 5, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.error).toBe(PAGINATION_TIMESTAMP_TIE_OVERFLOW);
      expect(pull.completeness).toBe("incomplete_capped");
    }
    expect(pull.events.length).toBeLessThan(8);
  });

  test("tie overflow with limit 200 and 205 events at one timestamp", async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
      createdAt: 9_000,
      path: `bulk-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 200, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.error).toBe(PAGINATION_TIMESTAMP_TIE_OVERFLOW);
    }
  });

  test("Wave2 #82: relay capped below pageSize still drains all history before complete", async () => {
    // Relay hard-caps at 5 events/page while the client requests limit 10.
    // 12 total events must all be fetched; stopping on sorted.length < limit loses history.
    const rows = Array.from({ length: 12 }, (_, index) => ({
      createdAt: 10_000 - index,
      path: `cap-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, 5);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 10, relayMaxLimit: 500, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("complete");
    expect(pull.events).toHaveLength(12);
    const ids = new Set(pull.events.map((event) => event.id));
    expect(ids.size).toBe(12);
  });

  test("Item 6: same-timestamp boundary under hard-cap must not report complete", async () => {
    // 8 events at one created_at; relay hard-caps at 5; client pageSize 10.
    // A naive drain treats the capped probe as exhausted and falsely completes.
    const rows = Array.from({ length: 8 }, (_, index) => ({
      createdAt: 9_000,
      path: `same-ts-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, 5);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 10, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("incomplete");
    if (pull.status === "incomplete") {
      expect(pull.error).toBe(PAGINATION_RELAY_HARD_CAP);
      expect(pull.completeness).toBe("incomplete_capped");
    }
    expect(pull.events.length).toBeLessThan(8);
  });

  test("Item 6: max-page budget returns incomplete instead of false complete", async () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      createdAt: 20_000 - index,
      path: `maxpage-${index}.md`,
    }));
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 3, maxPages: 2, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("error");
    if (pull.status === "error") {
      expect(pull.error).toBe(PAGINATION_MAX_PAGES);
    }
    expect(pull.events.length).toBeLessThan(20);
  });

  test("uncapped relay: 2 same-second events complete on initial pull", async () => {
    const rows = [
      { createdAt: 5_000, path: "same-a.md" },
      { createdAt: 5_000, path: "same-b.md" },
    ];
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId },
      { pageSize: 200, relayMaxLimit: 500, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("complete");
    if (pull.status === "complete") {
      expect(pull.completeness).toBe("verified_complete");
    }
    expect(pull.events).toHaveLength(2);
  });

  test("uncapped relay: 2 same-second events complete on incremental since pull", async () => {
    const rows = [
      { createdAt: 1_000, path: "old.md" },
      { createdAt: 5_000, path: "same-a.md" },
      { createdAt: 5_000, path: "same-b.md" },
    ];
    const events = await seedEvents({ signer, pubkey, vaultId, rows });
    const publisher = cappedPublisher(events, Number.POSITIVE_INFINITY);
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: [pubkey], vaultId, since: 4_999 },
      { pageSize: 200, relayMaxLimit: 500, skipNip11Lookup: true },
    );
    expect(pull.status).toBe("complete");
    expect(pull.events).toHaveLength(2);
    expect(
      pull.events.every((event) => event.created_at === 5_000),
    ).toBe(true);
  });
});