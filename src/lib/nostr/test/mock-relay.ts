import type { Event } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

type WsData = {
  authenticated: boolean;
  challenge?: string;
};

type NostrFilter = {
  kinds?: number[];
  authors?: string[];
  since?: number;
  until?: number;
  limit?: number;
  [tagKey: `#${string}`]: string[] | undefined;
};

export function matchesNostrFilter(event: Event, filter: NostrFilter): boolean {
  if (filter.kinds && filter.kinds.length > 0 && !filter.kinds.includes(event.kind)) {
    return false;
  }
  if (filter.authors && filter.authors.length > 0 && !filter.authors.includes(event.pubkey)) {
    return false;
  }
  if (filter.since !== undefined && event.created_at < filter.since) {
    return false;
  }
  if (filter.until !== undefined && event.created_at > filter.until) {
    return false;
  }
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#")) continue;
    if (!Array.isArray(values) || values.length === 0) continue;
    const tagValues = values.filter((value): value is string => typeof value === "string");
    const tagName = key.slice(1);
    const eventValues = event.tags
      .filter((tag) => tag[0] === tagName)
      .map((tag) => tag[1])
      .filter((value): value is string => typeof value === "string");
    const matchesTag = tagValues.some((value) => eventValues.includes(value));
    if (!matchesTag) return false;
  }
  return true;
}

export function sortNostrEventsNewestFirst(events: Event[]): Event[] {
  return [...events].sort((a, b) => {
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return b.id.localeCompare(a.id);
  });
}

/**
 * Minimal in-process Nostr relay for tests (EVENT / OK / AUTH / REQ).
 */
export class MockNostrRelay {
  readonly events: Event[] = [];
  private server: ReturnType<typeof Bun.serve<WsData>> | null = null;
  private readonly requireAuth: boolean;
  /** Max events returned per REQ (simulates relay response caps). */
  readonly reqEventCap: number;
  /**
   * When true, a REQ hard-cap does NOT emit a NOTICE (L1 silent-cap ambiguity).
   * Default false matches realistic relays that advertise truncation.
   */
  readonly silentCapWithoutNotice: boolean;
  /**
   * Optional NIP-11 `limitation.max_limit` served over HTTP with
   * `Accept: application/nostr+json`. Null/undefined → no max_limit field.
   */
  nip11MaxLimit: number | null;
  /** When set, REQ subscriptions fail with this message (no EOSE). */
  reqFailureMessage: string | null = null;
  /**
   * How REQ ends after matching EVENT frames:
   * - `eose` (default): send EOSE
   * - `close_without_eose`: CLOSED before EOSE (premature relay close)
   * - `hang`: send events but never EOSE/CLOSED (missing EOSE / timeout path)
   * - `drop_socket`: close the WebSocket mid-subscription
   */
  reqCloseMode: "eose" | "close_without_eose" | "hang" | "drop_socket" = "eose";

  constructor(options?: {
    requireAuth?: boolean;
    reqEventCap?: number;
    silentCapWithoutNotice?: boolean;
    nip11MaxLimit?: number | null;
  }) {
    this.requireAuth = options?.requireAuth ?? false;
    this.reqEventCap = options?.reqEventCap ?? Number.POSITIVE_INFINITY;
    this.silentCapWithoutNotice = options?.silentCapWithoutNotice ?? false;
    this.nip11MaxLimit =
      options?.nip11MaxLimit === undefined ? null : options.nip11MaxLimit;
  }

  get url(): string {
    if (!this.server) throw new Error("mock_relay_not_started");
    return `ws://127.0.0.1:${this.server.port}`;
  }

  start(): string {
    if (this.server) return this.url;
    const relay = this;
    this.server = Bun.serve<WsData>({
      port: 0,
      fetch(req, server) {
        if (server.upgrade(req, { data: { authenticated: !relay.requireAuth } })) {
          return undefined;
        }
        const accept = req.headers.get("accept") ?? "";
        // Browser clients look up NIP-11 over HTTP; allow CORS so Completeness
        // headroom is available during acceptance / multi-device Playwright runs.
        const corsHeaders: Record<string, string> = {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Accept",
        };
        if (req.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: corsHeaders });
        }
        if (accept.includes("application/nostr+json")) {
          const info: {
            name: string;
            limitation?: { max_limit: number };
          } = { name: "mock-nostr-relay" };
          if (
            relay.nip11MaxLimit != null &&
            Number.isFinite(relay.nip11MaxLimit) &&
            relay.nip11MaxLimit > 0
          ) {
            info.limitation = { max_limit: Math.floor(relay.nip11MaxLimit) };
          }
          return Response.json(info, {
            headers: {
              "Content-Type": "application/nostr+json",
              ...corsHeaders,
            },
          });
        }
        return new Response("mock nostr relay", {
          status: 200,
          headers: corsHeaders,
        });
      },
      websocket: {
        open(ws) {
          if (relay.requireAuth) {
            const challenge = crypto.randomUUID();
            ws.data.challenge = challenge;
            ws.data.authenticated = false;
            ws.send(JSON.stringify(["AUTH", challenge]));
          }
        },
        message(ws, message) {
          const text = typeof message === "string" ? message : new TextDecoder().decode(message);
          relay.handleMessage(ws, text);
        },
      },
    });
    return this.url;
  }

  stop(): void {
    this.server?.stop();
    this.server = null;
  }

  private handleMessage(
    ws: { data: WsData; send(data: string): void; close(): void },
    raw: string,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return;
    const [type, ...rest] = parsed as [string, ...unknown[]];

    if (type === "AUTH") {
      const event = rest[0] as Event;
      if (!event || !verifyEvent(event)) {
        ws.send(JSON.stringify(["OK", event?.id ?? "auth", false, "invalid: auth event"]));
        return;
      }
      ws.data.authenticated = true;
      ws.send(JSON.stringify(["OK", event.id, true, "auth ok"]));
      return;
    }

    if (type === "EVENT") {
      const event = rest[0] as Event;
      if (!event || !verifyEvent(event)) {
        ws.send(JSON.stringify(["OK", event?.id ?? "event", false, "invalid: event"]));
        return;
      }
      if (this.requireAuth && !ws.data.authenticated) {
        const challenge = ws.data.challenge ?? crypto.randomUUID();
        ws.data.challenge = challenge;
        ws.send(JSON.stringify(["OK", event.id, false, `auth-required: ${challenge}`]));
        ws.send(JSON.stringify(["AUTH", challenge]));
        return;
      }
      const dupe = this.events.some((stored) => stored.id === event.id);
      if (!dupe) this.events.push(event);
      ws.send(JSON.stringify(["OK", event.id, true, ""]));
      return;
    }

    if (type === "REQ") {
      const subId = String(rest[0] ?? "");
      if (this.requireAuth && !ws.data.authenticated) {
        const challenge = ws.data.challenge ?? crypto.randomUUID();
        ws.data.challenge = challenge;
        ws.send(JSON.stringify(["CLOSED", subId, `auth-required: ${challenge}`]));
        return;
      }
      if (this.reqFailureMessage) {
        ws.send(JSON.stringify(["CLOSED", subId, this.reqFailureMessage]));
        return;
      }

      const filters = rest
        .slice(1)
        .filter((entry): entry is NostrFilter => entry != null && typeof entry === "object");

      let matched = this.events;
      let requestedLimit = Number.POSITIVE_INFINITY;
      for (const filter of filters) {
        matched = matched.filter((event) => matchesNostrFilter(event, filter));
        if (typeof filter.limit === "number" && filter.limit > 0) {
          requestedLimit = Math.min(requestedLimit, filter.limit);
        }
      }
      matched = sortNostrEventsNewestFirst(matched);
      const hardCap =
        Number.isFinite(this.reqEventCap) && this.reqEventCap > 0
          ? this.reqEventCap
          : Number.POSITIVE_INFINITY;
      const pageCap = Math.min(matched.length, requestedLimit, hardCap);
      const limited = matched.slice(0, pageCap);
      // Realistic hard REQ caps: surface a NOTICE when the relay cuts below the
      // client-requested limit while more matching events exist — unless the
      // test explicitly opts into L1 silent-cap (no NOTICE).
      const silentlyCapped =
        Number.isFinite(hardCap) &&
        Number.isFinite(requestedLimit) &&
        hardCap < requestedLimit &&
        limited.length === hardCap &&
        matched.length > hardCap;
      if (silentlyCapped && !this.silentCapWithoutNotice) {
        ws.send(
          JSON.stringify([
            "NOTICE",
            `error: REQ result truncated by relay event cap (${hardCap})`,
          ]),
        );
      }

      for (const event of limited) {
        ws.send(JSON.stringify(["EVENT", subId, event]));
      }
      switch (this.reqCloseMode) {
        case "close_without_eose":
          ws.send(JSON.stringify(["CLOSED", subId, "error: premature close"]));
          return;
        case "hang":
          return;
        case "drop_socket":
          ws.close();
          return;
        case "eose":
        default:
          ws.send(JSON.stringify(["EOSE", subId]));
      }
    }
  }
}

export function queryMockRelayEvents(events: Event[], filters: NostrFilter[]): Event[] {
  let matched = events;
  for (const filter of filters) {
    matched = matched.filter((event) => matchesNostrFilter(event, filter));
  }
  matched = sortNostrEventsNewestFirst(matched);
  const limit = filters.map((filter) => filter.limit).find((value) => value != null);
  if (limit != null && limit > 0) {
    return matched.slice(0, Math.min(matched.length, limit));
  }
  return matched;
}