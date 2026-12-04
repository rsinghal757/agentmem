export const SW_CACHE_VERSION = "agentmem-shell-v1";

export const PRECACHE_URLS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  "/offline-fallback.html",
] as const;

/** Authenticated and user-specific API responses must never be stored. */
export function mustNotCacheRequest(request: Request, url: URL): boolean {
  if (url.pathname.startsWith("/api/")) {
    return true;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return true;
  }
  if (request.credentials === "include" && url.pathname.startsWith("/api/")) {
    return true;
  }
  return false;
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
  if (url.pathname === "/offline-fallback.html") {
    return true;
  }
  return false;
}

export function isNavigationRequest(request: Request): boolean {
  return request.mode === "navigate";
}