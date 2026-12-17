import type { Event } from "nostr-tools";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import { OXMEM_TAG_VAULT } from "@/lib/nostr/relay/constants";
import type { RelayPageQueryOutcome, RelayPublisher } from "./relay-publisher";
import { DEFAULT_RELAY_PAGE_TIMEOUT_MS } from "./relay-publisher";
import {
  effectiveRelayPageLimit,
  lookupRelayMaxLimit,
} from "./relay-nip11";

export const DEFAULT_RELAY_QUERY_PAGE_SIZE = 200;
export const DEFAULT_RELAY_QUERY_MAX_PAGES = 500;
export const PAGINATION_TIMESTAMP_TIE_OVERFLOW = "pagination_timestamp_tie_overflow";
export const PAGINATION_MAX_PAGES = "pagination_max_pages";
export const PAGINATION_RELAY_HARD_CAP = "pagination_relay_hard_cap";
export const PAGINATION_UNVERIFIED_AMBIGUOUS = "pagination_unverified_ambiguous";

/**
 * Proven completeness of a relay revision pull:
 * - verified_complete: exhaustion proven — either an empty first page, or
 *   same-timestamp cardinality with advertised NIP-11 headroom (probe strictly
 *   below max_limit), or distinct-timestamp drain where silent caps of 1 /
 *   pageSize / short-C have been ruled out. An empty page after stepping
 *   `until` below a still-unproven same-timestamp boundary is NOT proof.
 * - unverified_ambiguous: cannot rule out a silent relay cap without NOTICE /
 *   NIP-11 — must NOT advance complete-sync watermarks, but must NOT be treated
 *   as a fatal hard-cap that breaks ordinary same-second multi-device sync.
 *   Partial events remain usable; reconciliation stays eligible.
 * - incomplete_capped: known truncation (NOTICE / NIP-11 max_limit hit / hard cap)
 *
 * NIP-01 `until`+`limit` pagination cannot cryptographically prove completeness
 * when relays may silently truncate. NIP-11 `limitation.max_limit` is an
 * advertisement used as best-effort headroom evidence, not a guarantee.
 */
export type RelayPullCompleteness =
  | "verified_complete"
  | "unverified_ambiguous"
  | "incomplete_capped";

export type RelayRevisionQueryFilter = {
  authors: string[];
  vaultId: string;
  since?: number;
};

export type RelayPullOutcome =
  | {
      status: "complete";
      events: Event[];
      completeness: "verified_complete";
    }
  | {
      status: "incomplete";
      events: Event[];
      completeness: "unverified_ambiguous" | "incomplete_capped";
      error: string;
    }
  | { status: "error"; events: Event[]; error: string }
  | { status: "timeout"; events: Event[]; error: string };

export type RelayRevisionQueryOptions = {
  pageSize?: number;
  pageTimeoutMs?: number;
  /** Safety budget: never mark complete after this many non-empty pages. */
  maxPages?: number;
  /**
   * Optional known NIP-11 `limitation.max_limit`. When omitted, a best-effort
   * non-blocking lookup is attempted (short timeout / graceful fallback).
   */
  relayMaxLimit?: number | null;
  /** Skip NIP-11 network lookup (tests / callers that inject relayMaxLimit). */
  skipNip11Lookup?: boolean;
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
): Promise<{ status: "ok"; count: number; truncated?: boolean } | { status: "incomplete" }> {
  const page = await queryRelayPage(publisher, params, {
    since: createdAt,
    until: createdAt,
    limit: params.limit + 1,
  });
  if (page.status !== "complete") {
    return { status: "incomplete" };
  }
  return {
    status: "ok",
    count: page.events.length,
    truncated: page.truncated === true,
  };
}

type DrainFinish =
  | { kind: "continue"; until: number }
  | { kind: "overflow"; error: string; completeness: "incomplete_capped" }
  | { kind: "ambiguous"; error: string; completeness: "unverified_ambiguous" };

async function finishDrainOrOverflow(
  publisher: RelayPublisher,
  params: FilterParams,
  createdAt: number,
  collected: Event[],
  observedMaxPageSize: number,
  seenTruncatedPage: boolean,
  knownMaxLimit: number | null,
): Promise<DrainFinish> {
  const atTimestamp = countCollectedAtTimestamp(collected, createdAt);
  const probeRequested = params.limit + 1;
  const probe = await probeTimestampCardinality(publisher, params, createdAt);
  if (probe.status === "incomplete") {
    return {
      kind: "overflow",
      error: PAGINATION_TIMESTAMP_TIE_OVERFLOW,
      completeness: "incomplete_capped",
    };
  }

  const knownCap = knownMaxLimit != null && knownMaxLimit > 0 ? knownMaxLimit : null;
  const probeHitKnownMaxLimit =
    knownCap != null &&
    probe.count >= knownCap &&
    // Hitting the declared max means more same-ts events may exist.
    atTimestamp >= knownCap;

  // Hard-cap / silent-cap with a known truncation signal: a cardinality probe
  // that asks for more than the largest page we observed still returns exactly
  // that page size. More same-`created_at` events may exist — never treat as
  // exhausted, and never step `until` to createdAt-1 (that would skip unseen ties).
  //
  // Do NOT treat "probe.count === observedMaxPageSize && atTimestamp > 1" alone
  // as a hard cap: ordinary uncapped relays with 2+ same-second events look
  // identical (probe returns the true cardinality). Require a real truncation
  // signal (NOTICE / truncated flag / consecutive silent-cap pages / NIP-11).
  const probeHitHardCap =
    probeHitKnownMaxLimit ||
    (probe.count < probeRequested &&
      observedMaxPageSize > 0 &&
      probe.count === observedMaxPageSize &&
      (seenTruncatedPage || probe.truncated === true));

  if (probeHitHardCap) {
    return {
      kind: "overflow",
      error: PAGINATION_RELAY_HARD_CAP,
      completeness: "incomplete_capped",
    };
  }

  if (probe.count >= probeRequested && atTimestamp < probe.count) {
    return {
      kind: "overflow",
      error: PAGINATION_TIMESTAMP_TIE_OVERFLOW,
      completeness: "incomplete_capped",
    };
  }

  const looksExhausted = atTimestamp >= probe.count || probe.count < probeRequested;
  if (looksExhausted) {
    // Advertised NIP-11 max_limit: returning strictly fewer than max_limit is the
    // only headroom proof we accept for same-timestamp exhaustion. NIP-11 is an
    // advertisement, not a cryptographic guarantee — but without it, silent caps
    // of 1, of pageSize, or of any fixed C are indistinguishable from true
    // cardinality when the probe cannot exceed C.
    if (knownCap != null && probe.count < knownCap && atTimestamp < knownCap) {
      return { kind: "continue", until: Math.max(0, createdAt - 1) };
    }

    if (knownCap == null) {
      // Silent cap equals requested page size (e.g. cap 200 with pageSize 200 and
      // 201 same-ts events): probe(limit+1) returns exactly `limit`, then until
      // T-1 is empty — never treat that empty page as verified exhaustion.
      if (observedMaxPageSize >= params.limit && probe.count >= params.limit) {
        return {
          kind: "ambiguous",
          error: PAGINATION_UNVERIFIED_AMBIGUOUS,
          completeness: "unverified_ambiguous",
        };
      }

      // Silent cap of 1: every observed page has length 1 and the probe returns 1.
      // More same-`created_at` events may exist; stepping to T-1 yields an empty
      // page that must not become verified_complete.
      if (
        params.limit > 1 &&
        observedMaxPageSize === 1 &&
        probe.count === 1 &&
        atTimestamp === 1
      ) {
        return {
          kind: "ambiguous",
          error: PAGINATION_UNVERIFIED_AMBIGUOUS,
          completeness: "unverified_ambiguous",
        };
      }

      // Silent cap below pageSize with 2+ same-ts collected (e.g. 5/8 at T).
      // Mark unverified_ambiguous — never claim verified completeness.
      if (
        atTimestamp >= 2 &&
        observedMaxPageSize > 0 &&
        observedMaxPageSize < params.limit &&
        probe.count === atTimestamp
      ) {
        return {
          kind: "ambiguous",
          error: PAGINATION_UNVERIFIED_AMBIGUOUS,
          completeness: "unverified_ambiguous",
        };
      }
    }

    return { kind: "continue", until: Math.max(0, createdAt - 1) };
  }
  return {
    kind: "overflow",
    error: PAGINATION_TIMESTAMP_TIE_OVERFLOW,
    completeness: "incomplete_capped",
  };
}

async function resolveKnownMaxLimit(
  relayUrl: string,
  options?: RelayRevisionQueryOptions,
): Promise<number | null> {
  if (options?.relayMaxLimit !== undefined) {
    return options.relayMaxLimit;
  }
  if (options?.skipNip11Lookup === true) {
    return null;
  }
  const lookup = await lookupRelayMaxLimit(relayUrl);
  return lookup.maxLimit;
}

/** Backwards pagination (`until` + `limit`) for kind-78 revision pulls with vault tag filter. */
export async function pullRevisionEventsFromRelay(
  publisher: RelayPublisher,
  relayUrl: string,
  filter: RelayRevisionQueryFilter,
  options?: RelayRevisionQueryOptions,
): Promise<RelayPullOutcome> {
  const requestedLimit = options?.pageSize ?? DEFAULT_RELAY_QUERY_PAGE_SIZE;
  const knownMaxLimit = await resolveKnownMaxLimit(relayUrl, options);
  const limit = effectiveRelayPageLimit(requestedLimit, knownMaxLimit);
  const maxPages = options?.maxPages ?? DEFAULT_RELAY_QUERY_MAX_PAGES;
  const seen = new Set<string>();
  const collected: Event[] = [];
  let until: number | undefined = undefined;
  let drainBoundaryAt: number | null = null;
  let observedMaxPageSize = 0;
  let seenTruncatedPage = false;
  let pagesFetched = 0;
  let previousNonEmptyPageLength: number | null = null;
  // Silent-cap ambiguity at one timestamp must not certify the pull, but older
  // distinct timestamps can still be fetched best-effort.
  let sawUnverifiedAmbiguity = false;

  const finishVerifiedOrAmbiguous = (): RelayPullOutcome => {
    if (sawUnverifiedAmbiguity) {
      return {
        status: "incomplete",
        events: collected,
        completeness: "unverified_ambiguous",
        error: PAGINATION_UNVERIFIED_AMBIGUOUS,
      };
    }
    return {
      status: "complete",
      events: collected,
      completeness: "verified_complete",
    };
  };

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
      const pageHitKnownMax =
        knownMaxLimit != null &&
        page.length >= knownMaxLimit &&
        // Client asked for at least the declared max — this page is at the cap.
        limit >= knownMaxLimit;
      if (pageOutcome.truncated === true || pageHitKnownMax) {
        seenTruncatedPage = true;
      }
      const sorted = sortNewestFirst(page);
      let newInPage = 0;
      for (const event of sorted) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        collected.push(event);
        newInPage += 1;
      }

      if (sorted.length === 0) {
        // Empty page is not evidence that a prior same-timestamp boundary was
        // fully drained: stepping to T-1 after a silent cap leaves same-ts
        // remainders invisible. finishDrainOrOverflow must reject those cases
        // as unverified_ambiguous / incomplete_capped before we get here.
        // Empty while still parked on a truncated drain boundary → capped.
        if (seenTruncatedPage && drainBoundaryAt != null) {
          return {
            status: "incomplete",
            events: collected,
            completeness: "incomplete_capped",
            error: PAGINATION_RELAY_HARD_CAP,
          };
        }
        return finishVerifiedOrAmbiguous();
      }

      pagesFetched += 1;
      observedMaxPageSize = Math.max(observedMaxPageSize, sorted.length);

      const pageSingleTimestamp =
        sorted[0]!.created_at === sorted[sorted.length - 1]!.created_at;

      // Infer silent hard-cap without relying solely on a test double:
      // (a) adapter flagged truncated (NOTICE / explicit cap) — handled above
      // (b) consecutive advancing pages return the exact same short length C
      //     (fixed silent REQ cap below the client pageSize)
      // Do NOT mark truncation from a single short same-timestamp page: ordinary
      // uncapped relays with 2+ same-second events look identical and must still
      // converge (via verified_complete when NIP-11 proves headroom, or soft
      // unverified_ambiguous when max_limit is unknown — never a fatal hard-cap).
      if (
        previousNonEmptyPageLength != null &&
        newInPage > 0 &&
        sorted.length === previousNonEmptyPageLength &&
        sorted.length < limit &&
        sorted.length >= 2
      ) {
        seenTruncatedPage = true;
      }
      if (newInPage > 0) {
        previousNonEmptyPageLength = sorted.length;
      }

      if (pagesFetched > maxPages) {
        return {
          status: "error",
          events: collected,
          error: PAGINATION_MAX_PAGES,
        };
      }

      const newestInPage = sorted[0];
      const oldestInPage = sorted[sorted.length - 1];
      if (!newestInPage || !oldestInPage) {
        return finishVerifiedOrAmbiguous();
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
            observedMaxPageSize,
            seenTruncatedPage,
            knownMaxLimit,
          );
          if (finish.kind === "overflow") {
            return {
              status: "incomplete",
              events: collected,
              completeness: finish.completeness,
              error: finish.error,
            };
          }
          if (finish.kind === "ambiguous") {
            // Keep the pull unverified, but step below this boundary so older
            // timestamps are not permanently starved. Same-timestamp remainders
            // at the ambiguous boundary may still be missing.
            sawUnverifiedAmbiguity = true;
            if (drainBoundaryAt <= 0) {
              return {
                status: "incomplete",
                events: collected,
                completeness: finish.completeness,
                error: finish.error,
              };
            }
            until = drainBoundaryAt - 1;
            drainBoundaryAt = null;
            previousNonEmptyPageLength = null;
            continue;
          }
          until = finish.until;
          drainBoundaryAt = null;
          previousNonEmptyPageLength = null;
          continue;
        }
        return {
          status: "error",
          events: collected,
          error: "pagination_stalled",
        };
      }

      if (pageSingleTimestamp) {
        // L1 fast path: page of same-ts events hits a known NIP-11 max_limit.
        // More events at this timestamp may exist — never step to T-1 as complete.
        if (
          knownMaxLimit != null &&
          sorted.length >= knownMaxLimit &&
          limit >= knownMaxLimit
        ) {
          return {
            status: "incomplete",
            events: collected,
            completeness: "incomplete_capped",
            error: PAGINATION_RELAY_HARD_CAP,
          };
        }
        drainBoundaryAt = oldestInPage.created_at;
        until = oldestInPage.created_at;
        continue;
      }

      // Timestamp tie at the oldest boundary on a potentially capped page:
      // stay on `until = oldest` so we do not step over unseen same-timestamp events.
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

/** True when a pull proved exhaustion and watermarks may advance. */
export function isVerifiedCompletePull(outcome: RelayPullOutcome): boolean {
  return outcome.status === "complete" && outcome.completeness === "verified_complete";
}

/**
 * Soft incompleteness: events may still be applied, but complete-sync watermarks
 * must not advance and reconciliation must remain eligible. Must not be treated
 * as a fatal hard-cap that breaks multi-device sync UX.
 */
export function isUnverifiedAmbiguousPull(outcome: RelayPullOutcome): boolean {
  return (
    outcome.status === "incomplete" && outcome.completeness === "unverified_ambiguous"
  );
}
