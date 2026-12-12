import { SimplePool, type AbstractSimplePool } from "nostr-tools/pool";
import { makeAuthEvent } from "nostr-tools/nip42";
import type { Event, VerifiedEvent, EventTemplate } from "nostr-tools";
import { normalizeURL } from "nostr-tools/utils";
import type { NostrSigner } from "@/types/nostr-signer";

export type RelayPublishAck = {
  relayUrl: string;
  ok: boolean;
  message: string;
};

export type RelayPageQueryOutcome =
  | { status: "complete"; events: Event[] }
  | { status: "error"; events: Event[]; error: string }
  | { status: "timeout"; events: Event[]; error: string };

export type RelayPublisher = {
  publish(event: VerifiedEvent, options?: { relayUrls?: string[] }): Promise<RelayPublishAck[]>;
  queryEvents(relays: string[], filter: Parameters<SimplePool["querySync"]>[1]): Promise<Event[]>;
  queryEventsPage?: (
    relayUrl: string,
    filter: Parameters<SimplePool["querySync"]>[1],
    options?: { pageTimeoutMs?: number },
  ) => Promise<RelayPageQueryOutcome>;
  destroy(): void;
};

export const DEFAULT_RELAY_PAGE_TIMEOUT_MS = 10_000;

export function createSimplePoolPublisher(input: {
  relayUrls: string[];
  signer: NostrSigner;
}): RelayPublisher {
  const relays = [...input.relayUrls];
  const relayAllowlist = new Set(relays.map((url) => normalizeURL(url)));

  const onauth = async (template: EventTemplate) => input.signer.signEvent(template);

  type PoolAuthOptions = ConstructorParameters<typeof AbstractSimplePool>[0];
  const pool = new SimplePool({
    automaticallyAuth: (relayURL: string) =>
      relayAllowlist.has(normalizeURL(relayURL)) ? onauth : null,
  } as PoolAuthOptions);

  return {
    async publish(event: VerifiedEvent, options?: { relayUrls?: string[] }): Promise<RelayPublishAck[]> {
      const targetRelays = options?.relayUrls?.length ? [...options.relayUrls] : relays;
      const results = pool.publish(targetRelays, event, { onauth, maxWait: 8_000 });
      const acks = await Promise.all(
        results.map(async (resultPromise, index) => {
          const relayUrl = targetRelays[index]!;
          try {
            const message = await resultPromise;
            return { relayUrl, ok: true, message: String(message) };
          } catch (error) {
            return {
              relayUrl,
              ok: false,
              message: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return acks;
    },
    async queryEvents(relayUrls, filter) {
      return pool.querySync(relayUrls, filter, {
        maxWait: 8_000,
        onauth,
      } as Parameters<SimplePool["querySync"]>[2] & { onauth: typeof onauth });
    },
    queryEventsPage(relayUrl, filter, options) {
      return querySingleRelayPage(pool, relayUrl, filter, {
        pageTimeoutMs: options?.pageTimeoutMs ?? DEFAULT_RELAY_PAGE_TIMEOUT_MS,
        onauth,
      });
    },
    destroy() {
      pool.destroy();
    },
  };
}

/** Sign NIP-42 AUTH for a relay challenge (used by mock relay tests). */
function querySingleRelayPage(
  pool: SimplePool,
  relayUrl: string,
  filter: Parameters<SimplePool["querySync"]>[1],
  params: {
    pageTimeoutMs: number;
    onauth: (template: EventTemplate) => Promise<VerifiedEvent>;
  },
): Promise<RelayPageQueryOutcome> {
  const events: Event[] = [];
  let eoseReceived = false;
  let closeReason = "relay_closed_before_eose";
  let settled = false;

  return new Promise<RelayPageQueryOutcome>((resolve) => {
    const finish = (outcome: RelayPageQueryOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sub.close();
      } catch {
        /* ignore */
      }
      resolve(outcome);
    };

    const sub = pool.subscribe([relayUrl], filter, {
      onevent(event) {
        events.push(event);
      },
      oneose() {
        eoseReceived = true;
        finish({ status: "complete", events });
      },
      onclose(reasons) {
        if (eoseReceived || settled) return;
        closeReason = reasons[0]?.reason ?? closeReason;
        finish({
          status: "error",
          events,
          error: "relay_closed_before_eose",
        });
      },
      onauth: params.onauth,
    });

    const timer = setTimeout(() => {
      if (eoseReceived || settled) return;
      finish({
        status: "timeout",
        events,
        error: "relay_eose_timeout",
      });
    }, params.pageTimeoutMs);
  });
}

export async function signRelayAuthChallenge(
  signer: NostrSigner,
  relayUrl: string,
  challenge: string,
): Promise<VerifiedEvent> {
  const template = makeAuthEvent(relayUrl, challenge);
  return signer.signEvent(template);
}