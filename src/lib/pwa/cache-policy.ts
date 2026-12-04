import { swCacheName } from "./sw-build-id";

export { swCacheName, AGENTMEM_CACHE_PREFIX } from "./sw-build-id";

export const SW_MESSAGE_CLEAR_CACHES = "AGENTMEM_CLEAR_CACHES" as const;

/** Precached user-agnostic offline workspace (client-only shell). */
export const OFFLINE_WORKSPACE_URL = "/offline";

/** Legacy text-only fallback if the workspace shell is unavailable. */
export const OFFLINE_SHELL_URL = "/offline-fallback.html";

export const PRECACHE_URLS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  OFFLINE_WORKSPACE_URL,
  OFFLINE_SHELL_URL,
] as const;

export type SwFetchStrategy =
  | { type: "network-only" }
  | { type: "cache-first-static" }
  | { type: "navigation-offline-shell" };

export function buildSwCacheName(buildId: string): string {
  return swCacheName(buildId);
}

export function offlineNavigationShellUrl(): string {
  return OFFLINE_WORKSPACE_URL;
}

/** Same-origin check from the service worker's perspective. */
export function isSameOriginRequest(workerOrigin: string, url: URL): boolean {
  return url.origin === workerOrigin;
}

export function isNextRscRequest(request: Request, url: URL): boolean {
  if (url.searchParams.has("_rsc")) {
    return true;
  }
  if (request.headers.get("RSC") === "1") {
    return true;
  }
  for (const [headerName] of request.headers) {
    if (headerName.toLowerCase().startsWith("next-router-")) {
      return true;
    }
  }
  return false;
}

/** Requests that must never be stored or served from a runtime cache. */
export function mustBypassCacheForRequest(request: Request, url: URL): boolean {
  if (url.pathname.startsWith("/api/")) {
    return true;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return true;
  }
  if (isNextRscRequest(request, url)) {
    return true;
  }
  return false;
}

export function isOfflineWorkspacePathname(pathname: string): boolean {
  return pathname === OFFLINE_WORKSPACE_URL;
}

export function isPrecachedShellAssetPath(pathname: string): boolean {
  return isOfflineWorkspacePathname(pathname) || pathname === OFFLINE_SHELL_URL;
}

/** Match options for the precached `/offline` document (note links use `?note=`). */
export function offlineWorkspaceShellCacheQuery(): CacheQueryOptions {
  return { ignoreSearch: true };
}

export function isStaticAssetRequest(url: URL): boolean {
  if (url.pathname.startsWith("/_next/static/")) {
    return true;
  }
  if (url.pathname.startsWith("/icons/")) {
    return true;
  }
  if (url.pathname.endsWith(".webmanifest")) {
    return true;
  }
  if (isPrecachedShellAssetPath(url.pathname)) {
    return true;
  }
  return false;
}

export function isNavigationRequest(request: Request): boolean {
  return request.mode === "navigate";
}

/** Responses that must not be written to Cache Storage. */
export function responseMustNotBeStored(response: Response): boolean {
  const cacheControl = (response.headers.get("Cache-Control") ?? "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) {
    return true;
  }
  if (response.headers.has("Set-Cookie")) {
    return true;
  }
  return false;
}

export function shouldStoreStaticAssetResponse(response: Response): boolean {
  if (!response.ok) {
    return false;
  }
  return !responseMustNotBeStored(response);
}

/**
 * Decide how the service worker handles a fetch.
 * Only static assets may be cached at runtime; navigations use a user-agnostic
 * offline shell only (never per-URL HTML).
 */
export function classifySwFetch(
  request: Request,
  workerOrigin: string,
): SwFetchStrategy {
  const url = new URL(request.url);

  if (!isSameOriginRequest(workerOrigin, url)) {
    return { type: "network-only" };
  }

  if (mustBypassCacheForRequest(request, url)) {
    return { type: "network-only" };
  }

  if (isNavigationRequest(request)) {
    return { type: "navigation-offline-shell" };
  }

  if (isStaticAssetRequest(url)) {
    return { type: "cache-first-static" };
  }

  return { type: "network-only" };
}

/** @deprecated Use mustBypassCacheForRequest */
export function mustNotCacheRequest(request: Request, url: URL): boolean {
  return mustBypassCacheForRequest(request, url);
}