/// <reference lib="webworker" />

/** Keep cache rules aligned with src/lib/pwa/cache-policy.ts */
const CACHE = "agentmem-shell-v1";
const PRECACHE_URLS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  "/offline-fallback.html",
];

function mustNotCacheRequest(request, url) {
  if (url.pathname.startsWith("/api/")) {
    return true;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return true;
  }
  return false;
}

function isStaticAssetRequest(url) {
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

function isNavigationRequest(request) {
  return request.mode === "navigate";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  if (mustNotCacheRequest(request, url)) {
    event.respondWith(fetch(request));
    return;
  }

  if (isStaticAssetRequest(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (isNavigationRequest(request)) {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  event.respondWith(networkFirst(request));
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok && request.method === "GET") {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }
    throw new Error("Offline and no cached response.");
  }
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }
    const fallback = await caches.match("/offline-fallback.html");
    if (fallback) {
      return fallback;
    }
    throw new Error("Offline with no cached shell.");
  }
}