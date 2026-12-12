/**
 * Best-effort NIP-11 relay information document fetch + cache.
 * Used to learn `limitation.max_limit` so pagination can treat known caps
 * as `incomplete_capped` instead of silent ambiguity.
 */

export type Nip11RelayInfo = {
  limitation?: {
    max_limit?: number;
  };
};

export type RelayMaxLimitLookup = {
  /** Declared NIP-11 `limitation.max_limit`, or null when unknown/unavailable. */
  maxLimit: number | null;
  source: "nip11" | "unavailable" | "invalid" | "timeout" | "injected";
};

const DEFAULT_NIP11_TIMEOUT_MS = 1_500;

type CacheEntry = {
  value: RelayMaxLimitLookup;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;

type Nip11Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

let fetchImpl: Nip11Fetch | null = null;
let injectedMaxLimits = new Map<string, number | null>();

export function setNip11FetchForTests(next: Nip11Fetch | null): void {
  fetchImpl = next;
}

export function setInjectedRelayMaxLimitForTests(
  relayUrl: string,
  maxLimit: number | null,
): void {
  injectedMaxLimits.set(normalizeRelayHttpBase(relayUrl), maxLimit);
}

export function clearRelayNip11CacheForTests(): void {
  cache.clear();
  injectedMaxLimits = new Map();
  fetchImpl = null;
}

/** Convert `ws(s)://host/path` → `http(s)://host/path` for NIP-11. */
export function relayUrlToHttpInfoUrl(relayUrl: string): string {
  const trimmed = relayUrl.trim();
  if (trimmed.startsWith("wss://")) return `https://${trimmed.slice("wss://".length)}`;
  if (trimmed.startsWith("ws://")) return `http://${trimmed.slice("ws://".length)}`;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) return trimmed;
  return trimmed;
}

function normalizeRelayHttpBase(relayUrl: string): string {
  try {
    const url = new URL(relayUrlToHttpInfoUrl(relayUrl));
    url.hash = "";
    url.search = "";
    // Strip trailing slash for stable cache keys.
    const path = url.pathname.replace(/\/+$/, "") || "/";
    url.pathname = path === "/" ? "/" : path;
    return url.toString().replace(/\/$/, "");
  } catch {
    return relayUrlToHttpInfoUrl(relayUrl).replace(/\/+$/, "");
  }
}

function parseMaxLimit(info: unknown): number | null {
  if (!info || typeof info !== "object") return null;
  const limitation = (info as Nip11RelayInfo).limitation;
  if (!limitation || typeof limitation !== "object") return null;
  const maxLimit = limitation.max_limit;
  if (typeof maxLimit !== "number" || !Number.isFinite(maxLimit) || maxLimit < 1) {
    return null;
  }
  return Math.floor(maxLimit);
}

/**
 * Best-effort NIP-11 lookup. Never throws; short timeout; cached.
 * Callers must treat `maxLimit: null` as unknown (ambiguous-cap path).
 */
export async function lookupRelayMaxLimit(
  relayUrl: string,
  options?: { timeoutMs?: number; cacheTtlMs?: number },
): Promise<RelayMaxLimitLookup> {
  const key = normalizeRelayHttpBase(relayUrl);
  if (injectedMaxLimits.has(key)) {
    return {
      maxLimit: injectedMaxLimits.get(key) ?? null,
      source: "injected",
    };
  }

  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_NIP11_TIMEOUT_MS;
  const cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const infoUrl = relayUrlToHttpInfoUrl(relayUrl);
  const doFetch = fetchImpl ?? globalThis.fetch;

  if (typeof doFetch !== "function") {
    const unavailable: RelayMaxLimitLookup = { maxLimit: null, source: "unavailable" };
    cache.set(key, { value: unavailable, expiresAt: now + cacheTtlMs });
    return unavailable;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(infoUrl, {
      method: "GET",
      headers: { Accept: "application/nostr+json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      const unavailable: RelayMaxLimitLookup = { maxLimit: null, source: "unavailable" };
      cache.set(key, { value: unavailable, expiresAt: now + Math.min(cacheTtlMs, 30_000) });
      return unavailable;
    }
    const json = (await response.json()) as unknown;
    const maxLimit = parseMaxLimit(json);
    const value: RelayMaxLimitLookup =
      maxLimit == null
        ? { maxLimit: null, source: "invalid" }
        : { maxLimit, source: "nip11" };
    cache.set(key, { value, expiresAt: now + cacheTtlMs });
    return value;
  } catch (error) {
    const timedOut =
      (error instanceof Error && error.name === "AbortError") ||
      (typeof DOMException !== "undefined" &&
        error instanceof DOMException &&
        error.name === "AbortError");
    const value: RelayMaxLimitLookup = {
      maxLimit: null,
      source: timedOut ? "timeout" : "unavailable",
    };
    cache.set(key, { value, expiresAt: now + Math.min(cacheTtlMs, 30_000) });
    return value;
  } finally {
    clearTimeout(timer);
  }
}

/** Effective REQ page size given a client request and optional NIP-11 max_limit. */
export function effectiveRelayPageLimit(
  requestedLimit: number,
  maxLimit: number | null | undefined,
): number {
  if (maxLimit == null || !Number.isFinite(maxLimit) || maxLimit < 1) {
    return requestedLimit;
  }
  return Math.min(requestedLimit, Math.floor(maxLimit));
}
