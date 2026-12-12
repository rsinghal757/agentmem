import { describe, expect, test } from "bun:test";
import type { Event } from "nostr-tools";
import { pullRevisionEventsFromRelay } from "./relay-revision-query";
import type { RelayPublisher } from "./relay-publisher";

function stubEvent(id: string, createdAt: number): Event {
  return {
    id,
    kind: 78,
    pubkey: "00".repeat(32),
    created_at: createdAt,
    tags: [["vault", "v"]],
    content: "",
    sig: "sig",
  };
}

describe("pullRevisionEventsFromRelay EOSE tracking", () => {
  const relayUrl = "ws://mock";

  test("timeout before EOSE does not report complete", async () => {
    const publisher: RelayPublisher = {
      async queryEvents() {
        return [];
      },
      async queryEventsPage() {
        return { status: "timeout", events: [stubEvent("a", 10)], error: "relay_eose_timeout" };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: ["aa"], vaultId: "v" },
      { pageSize: 5, pageTimeoutMs: 5 },
    );
    expect(pull.status).toBe("timeout");
  });

  test("relay close before EOSE surfaces error status", async () => {
    const publisher: RelayPublisher = {
      async queryEvents() {
        return [];
      },
      async queryEventsPage() {
        return {
          status: "error",
          events: [],
          error: "relay_closed_before_eose",
        };
      },
      async publish() {
        return [];
      },
      destroy() {},
    };
    const pull = await pullRevisionEventsFromRelay(
      publisher,
      relayUrl,
      { authors: ["aa"], vaultId: "v" },
      { pageSize: 5 },
    );
    expect(pull.status).toBe("error");
    if (pull.status === "error") {
      expect(pull.error).toBe("relay_closed_before_eose");
    }
  });
});