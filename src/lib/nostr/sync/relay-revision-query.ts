import type { Event } from "nostr-tools";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import { OXMEM_TAG_VAULT } from "@/lib/nostr/relay/constants";
import type { RelayPublisher } from "./relay-publisher";

export const DEFAULT_RELAY_QUERY_PAGE_SIZE = 200;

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

  const tagFilter: Record<string, string[]> = {
    [`#${OXMEM_TAG_VAULT}`]: [filter.vaultId],
  };

  try {
    for (;;) {
      const page = await publisher.queryEvents([relayUrl], {
        kinds: [OXMEM_KIND_REVISION],
        authors: filter.authors,
        since: filter.since,
        until,
        limit,
        ...tagFilter,
      });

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

      const oldestInPage = sorted[sorted.length - 1];
      if (!oldestInPage) {
        return { status: "complete", events: collected };
      }

      if (sorted.length < limit) {
        return { status: "complete", events: collected };
      }

      if (newInPage === 0) {
        return {
          status: "error",
          events: collected,
          error: "pagination_stalled",
        };
      }

      const nextUntil =
        oldestInPage.created_at > 0 ? oldestInPage.created_at - 1 : 0;
      if (until !== undefined && nextUntil >= until) {
        return { status: "complete", events: collected };
      }
      until = nextUntil;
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