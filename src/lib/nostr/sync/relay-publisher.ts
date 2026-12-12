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
  | {
      status: "complete";
      events: Event[];
      /**
       * True when the relay (or test double) cut the page at a hard REQ cap
       * below the requested filter limit. Callers must not treat timestamp
       * exhaustion as proven when this is set.
       */
      truncated?: boolean;
    }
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

/** True when a relay NOTICE indicates a REQ/result cap or truncation. */
export function looksLikeRelayCapNotice(message: string): boolean {
  return /truncat|hard.?cap|req\s*cap|event\s*cap|result\s*limit|rate.?limit|too many|limit exceeded|max events/i.test(
    message,
  );
}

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

/**
 * Single-relay REQ that distinguishes real EOSE from nostr-tools pool quirks:
 * - CLOSED / socket drop is reported via `onclose`, but the pool also fires `oneose`
 *   first (`handleClose` → `handleEose`). We defer completion one microtask so a
 *   coupled close is never treated as a successful EOSE.
 * - Subscriptions synthesize EOSE after `maxWait` / `baseEoseTimeout` (~4.4s) even
 *   when the relay never sent EOSE. Keep synthetic EOSE far beyond our page timeout
 *   and treat our timer as the authoritative missing-EOSE path.
 */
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
  let settled = false;
  let sawClose = false;
  let sawCapNotice = false;
  let noticeAttachment:
    | {
        relay: { onnotice?: ((msg: string) => void) | null };
        previous: ((msg: string) => void) | null | undefined;
        wrapper: (msg: string) => void;
      }
    | null = null;

  return new Promise<RelayPageQueryOutcome>((resolve) => {
    const restoreOnnotice = () => {
      const attached = noticeAttachment;
      if (!attached) return;
      noticeAttachment = null;
      // Only restore if our wrapper is still installed (avoid clobbering a
      // newer page's listener on the shared relay connection).
      if (attached.relay.onnotice === attached.wrapper) {
        attached.relay.onnotice = attached.previous ?? null;
      }
    };

    const finish = (outcome: RelayPageQueryOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        void sub.close();
      } catch {
        /* ignore */
      }
      try {
        restoreOnnotice();
      } catch {
        /* ignore */
      }
      resolve(outcome);
    };

    // Attach NOTICE listener on the concrete relay so silent/hard REQ caps
    // advertised by the relay are visible to pagination (not only test doubles).
    // Always restore the previous handler when the page settles so the wrapper
    // chain does not leak/grow across pages.
    void pool
      .ensureRelay(normalizeURL(relayUrl), {
        connectionTimeout: Math.min(params.pageTimeoutMs, 5_000),
      })
      .then((relay) => {
        if (settled) return;
        const previous = relay.onnotice;
        const wrapper = (message: string) => {
          if (looksLikeRelayCapNotice(message)) {
            sawCapNotice = true;
          }
          previous?.(message);
        };
        noticeAttachment = { relay, previous, wrapper };
        relay.onnotice = wrapper;
      })
      .catch(() => {
        /* subscribe path reports connection failures via onclose */
      });

    const sub = pool.subscribe([relayUrl], filter, {
      // Keep pool-synthesized EOSE well after our authoritative page timeout.
      maxWait: Math.max(params.pageTimeoutMs + 60_000, 120_000),
      onevent(event) {
        events.push(event);
      },
      oneose() {
        queueMicrotask(() => {
          if (settled) return;
          if (sawClose) {
            finish({
              status: "error",
              events,
              error: "relay_closed_before_eose",
            });
            return;
          }
          // Only NOTICE (or an explicit adapter) proves a relay-side cap.
          // Hitting the client-requested `limit` is normal pagination, not truncation.
          finish({
            status: "complete",
            events,
            ...(sawCapNotice ? { truncated: true } : {}),
          });
        });
      },
      onclose() {
        sawClose = true;
        queueMicrotask(() => {
          if (settled) return;
          // Real EOSE does not fire onclose until we close the sub in `finish`.
          // CLOSED / socket drop reaches here (often after a pool-synthetic oneose).
          finish({
            status: "error",
            events,
            error: "relay_closed_before_eose",
          });
        });
      },
      onauth: params.onauth,
    });

    const timer = setTimeout(() => {
      if (settled) return;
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