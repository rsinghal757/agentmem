import type { Event } from "nostr-tools";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import { OXMEM_TAG_VAULT } from "@/lib/nostr/relay/constants";
import type { RelayPageQueryOutcome, RelayPublisher } from "./relay-publisher";
import { DEFAULT_RELAY_PAGE_TIMEOUT_MS } from "./relay-publisher";

export const DEFAULT_RELAY_QUERY_PAGE_SIZE = 200;
export const PAGINATION_TIMESTAMP_TIE_OVERFLOW = "pagination_timestamp_tie_overflow";

export type RelayRevisionQueryFilter = {
  authors: string[];
  vaultId: string;
  since?: number;
};

export type RelayPullOutcome =
  | { status: "complete"; events: Event[] }
  | { status: "error"; events: Event[]; error: string }
  | { status: "timeout"; events: Event[]; error: string };

export type RelayRevisionQueryOptions = {
  pageSize?: number;
  pageTimeoutMs?: number;
};

function sortNewestFirst(events: Event[]): Event[] {
  return [...events].sort((a, b) => {
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return b.id.localeCompare(a.id);
  });
}

function dedupeById(events: Event[]): Event[] {
  const byId = new Map<string, Event>();
  for (const event of events) {
    if (!byId.has(event.id)) byId.set(event.id, event);
  }
  return [...byId.values()];
}

function countCollectedAtTimestamp(events: Event[], createdAt: number): number {
  let count = 0;
  for (const event of events) {
    if (event.created_at === createdAt) count += 1;
  }
  return count;
}

type FilterParams = RelayRevisionQueryFilter & {
  relayUrl: string;
  limit: number;
};

async function queryRelayPage(
  publisher: RelayPublisher,
  params: FilterParams,
  extra?: { since?: number; until?: number; limit?: number; pageTimeoutMs?: number },
): Promise<RelayPageQueryOutcome> {
  const tagFilter: Record<string, string[]> = {
    [`#${OXMEM_TAG_VAULT}`]: [params.vaultId],
  };
  const filter = {
    kinds: [OXMEM_KIND_REVISION],
    authors: params.authors,
    since: extra?.since ?? params.since,
    until: extra?.until,
    limit: extra?.limit ?? params.limit,
    ...tagFilter,
  };
  if (typeof publisher.queryEventsPage === "function") {
    return publisher.queryEventsPage(params.relayUrl, filter, {
      pageTimeoutMs: extra?.pageTimeoutMs,
    });
  }
  const events = await publisher.queryEvents([params.relayUrl], filter);
  return { status: "complete", events };
}

/**
 * Probe how many relay-visible events share `created_at` (request `limit + 1`).
 * Incomplete probes must not be treated as an exhausted timestamp.
 */
async function probeTimestampCardinality(
  publisher: RelayPublisher,
  params: FilterParams,
  createdAt: number,
): Promise<{ status: "ok"; count: number } | { status: "incomplete" }> {
  const page = await queryRelayPage(publisher, params, {
    since: createdAt,
    until: createdAt,
    limit: params.limit + 1,
  });
  if (page.status !== "complete") {
    return { status: "incomplete" };
  }
  return { status: "ok", count: page.events.length };
}

async function finishDrainOrOverflow(
  publisher: RelayPublisher,
  params: FilterParams,
  createdAt: number,
  collected: Event[],
): Promise<{ kind: "continue"; until: number } | { kind: "overflow" }> {
  const atTimestamp = countCollectedAtTimestamp(collected, createdAt);
  const probe = await probeTimestampCardinality(publisher, params, createdAt);
  if (probe.status === "incomplete") {
    return { kind: "overflow" };
  }
  if (probe.count <= params.limit || atTimestamp >= probe.count) {
    return { kind: "continue", until: Math.max(0, createdAt - 1) };
  }
  return { kind: "overflow" };
}

/** Backwards pagination (`until` + `limit`) for kind-78 revision pulls with vault tag filter. */
export async function pullRevisionEventsFromRelay(
  publisher: RelayPublisher,
  relayUrl: string,
  filter: RelayRevisionQueryFilter,
  options?: RelayRevisionQueryOptions,
): Promise<RelayPullOutcome> {
  const limit = options?.pageSize ?? DEFAULT_RELAY_QUERY_PAGE_SIZE;
  const seen = new Set<string>();
  const collected: Event[] = [];
  let until: number | undefined = undefined;
  let drainBoundaryAt: number | null = null;

  const params: FilterParams = { ...filter, relayUrl, limit };
  const pageTimeoutMs = options?.pageTimeoutMs ?? DEFAULT_RELAY_PAGE_TIMEOUT_MS;

  try {
    for (;;) {
      const pageOutcome = await queryRelayPage(publisher, params, { until, pageTimeoutMs });
      if (pageOutcome.status !== "complete") {
        return {
          status: pageOutcome.status,
          events: collected,
          error: pageOutcome.error,
        };
      }
      const page = pageOutcome.events;
      const sorted = sortNewestFirst(page);
      let newInPage = 0;
      for (const event of sorted) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        collected.push(event);
        newInPage += 1;
      }

      if (sorted.length === 0) {
        return { status: "complete", events: collected };
      }

      const newestInPage = sorted[0];
      const oldestInPage = sorted[sorted.length - 1];
      if (!newestInPage || !oldestInPage) {
        return { status: "complete", events: collected };
      }

      // Do NOT treat sorted.length < limit as complete: relays may hard-cap
      // responses below the requested page size. Keep paginating with `until`
      // until a page returns empty (or stall/overflow handling fires).

      if (newInPage === 0) {
        if (drainBoundaryAt != null) {
          const finish = await finishDrainOrOverflow(
            publisher,
            params,
            drainBoundaryAt,
            collected,
          );
          if (finish.kind === "overflow") {
            return {
              status: "error",
              events: collected,
              error: PAGINATION_TIMESTAMP_TIE_OVERFLOW,
            };
          }
          until = finish.until;
          drainBoundaryAt = null;
          continue;
        }
        return {
          status: "error",
          events: collected,
          error: "pagination_stalled",
        };
      }

      const pageSingleTimestamp =
        newestInPage.created_at === oldestInPage.created_at;

      if (pageSingleTimestamp) {
        drainBoundaryAt = oldestInPage.created_at;
        until = oldestInPage.created_at;
        continue;
      }

      drainBoundaryAt = oldestInPage.created_at;
      until = oldestInPage.created_at;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = /timeout|timed out|maxWait/i.test(message);
    return {
      status: timedOut ? "timeout" : "error",
      events: collected,
      error: message,
    };
  }
}

export function mergeRelayPullEvents(events: Event[]): Event[] {
  return dedupeById(events);
}