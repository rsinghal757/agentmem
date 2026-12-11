import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import type { Event } from "nostr-tools";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import { createSimplePoolPublisher } from "./relay-publisher";
import { buildSignedRevisionEvent } from "@/lib/nostr/relay/event-builder";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";

bindNostrPoolWebSocket(globalThis.WebSocket);

describe("relay query NIP-42 auth", () => {
  let relay: MockNostrRelay;
  let signer: MemoryNostrSigner;
  let pubkey: string;

  beforeEach(() => {
    relay = new MockNostrRelay({ requireAuth: true });
    relay.start();
    const secret = generateSecretKey();
    signer = new MemoryNostrSigner(secret);
    pubkey = getPublicKey(secret);
  });

  afterEach(() => {
    relay.stop();
  });

  test("queryEvents authenticates before REQ on protected relay", async () => {
    const revision = createNoteRevision({
      noteId: "note-q",
      revisionId: "rev-q",
      path: "q.md",
      markdown: "query me",
      operation: "create",
      parentRevisionIds: [],
    });
    const { event } = await buildSignedRevisionEvent({
      signer,
      authorPubkeyHex: pubkey,
      vaultId: "vault-query",
      revision,
    });
    relay.events.push(event as Event);

    const publisher = createSimplePoolPublisher({
      relayUrls: [relay.url],
      signer,
    });
    try {
      const events = await publisher.queryEvents([relay.url], {
        kinds: [OXMEM_KIND_REVISION],
        authors: [pubkey],
      });
      expect(events.length).toBe(1);
      expect(events[0]?.id).toBe(event.id);
    } finally {
      publisher.destroy();
    }
  });
});