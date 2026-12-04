/// <reference lib="webworker" />

import {
  AGENTMEM_CACHE_PREFIX,
  buildSwCacheName,
  classifySwFetch,
  PRECACHE_URLS,
  shouldStoreStaticAssetResponse,
  SW_MESSAGE_CLEAR_CACHES,
  OFFLINE_SHELL_URL,
  OFFLINE_WORKSPACE_URL,
  offlineNavigationShellUrl,
} from "../lib/pwa/cache-policy";

declare const SW_BUILD_ID: string;

const CACHE_NAME = buildSwCacheName(SW_BUILD_ID);

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener("install", (event) => {
  event.waitUntil(precacheShellAssets());
  void sw.skipWaiting();
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(AGENTMEM_CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
  void sw.clients.claim();
});

sw.addEventListener("message", (event) => {
  const data = event.data as { type?: string } | null;
  if (data?.type === SW_MESSAGE_CLEAR_CACHES) {
    event.waitUntil(clearAllAgentmemCaches());
  }
});

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  const strategy = classifySwFetch(request, sw.location.origin);

  switch (strategy.type) {
    case "network-only":
      event.respondWith(fetch(request));
      return;
    case "cache-first-static":
      event.respondWith(cacheFirstStatic(request));
      return;
    case "navigation-offline-shell":
      event.respondWith(navigationOfflineShell(request));
      return;
    default:
      event.respondWith(fetch(request));
  }
});

async function precacheShellAssets(): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll([...PRECACHE_URLS]);
}

async function clearAllAgentmemCaches(): Promise<void> {
  const keys = await caches.keys();
  await Promise.all(
    keys.filter((key) => key.startsWith(AGENTMEM_CACHE_PREFIX)).map((key) => caches.delete(key)),
  );
  await precacheShellAssets();
}

async function storeInCacheBestEffort(request: Request, response: Response): Promise<void> {
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch {
    // Quota or other Cache Storage errors must not fail the network response.
  }
}

async function cacheFirstStatic(request: Request) {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (shouldStoreStaticAssetResponse(response)) {
    await storeInCacheBestEffort(request, response);
  }
  return response;
}

async function navigationOfflineShell(request: Request) {
  try {
    return await fetch(request);
  } catch {
    const shellPath = offlineNavigationShellUrl();
    const workspaceShell =
      (await caches.match(shellPath)) ?? (await caches.match(OFFLINE_WORKSPACE_URL));
    if (workspaceShell) {
      return workspaceShell;
    }
    const fallback = await caches.match(OFFLINE_SHELL_URL);
    if (fallback) {
      return fallback;
    }
    throw new Error("Offline with no cached shell.");
  }
}