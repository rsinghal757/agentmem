import { describe, expect, test } from "bun:test";
import {
  buildSwCacheName,
  classifySwFetch,
  isNextRscRequest,
  isPrecachedShellAssetPath,
  isSameOriginRequest,
  isNavigationRequest,
  isStaticAssetRequest,
  mustBypassCacheForRequest,
  OFFLINE_WORKSPACE_URL,
  offlineNavigationShellUrl,
  offlineWorkspaceShellCacheQuery,
  PRECACHE_URLS,
  responseMustNotBeStored,
  shouldStoreStaticAssetResponse,
} from "./cache-policy";

const ORIGIN = "https://app.example";

function req(url: string, init?: RequestInit & { mode?: RequestMode }): Request {
  return new Request(`${ORIGIN}${url}`, init);
}

describe("service worker cache policy", () => {
  test("never caches API routes", () => {
    const request = req("/api/vault/files?path=", { method: "GET" });
    const url = new URL(request.url);
    expect(mustBypassCacheForRequest(request, url)).toBe(true);
  });

  test("does not cache mutating requests", () => {
    const request = req("/vault/note", { method: "POST" });
    const url = new URL(request.url);
    expect(mustBypassCacheForRequest(request, url)).toBe(true);
  });

  test("detects Next.js RSC flight via _rsc query", () => {
    const request = req("/vault/note?_rsc=abc", { method: "GET" });
    expect(isNextRscRequest(request, new URL(request.url))).toBe(true);
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "network-only" });
  });

  test("detects Next.js RSC flight via RSC header", () => {
    const request = new Request(`${ORIGIN}/vault/note`, {
      headers: { RSC: "1" },
    });
    expect(isNextRscRequest(request, new URL(request.url))).toBe(true);
  });

  test("detects Next.js flight via Next-Router-State-Tree header", () => {
    const request = new Request(`${ORIGIN}/vault/note`, {
      headers: { "Next-Router-State-Tree": "[]" },
    });
    expect(isNextRscRequest(request, new URL(request.url))).toBe(true);
  });

  test("rejects caching responses with Cache-Control no-store", () => {
    const response = new Response("x", { headers: { "Cache-Control": "no-store" } });
    expect(responseMustNotBeStored(response)).toBe(true);
    expect(shouldStoreStaticAssetResponse(response)).toBe(false);
  });

  test("rejects caching responses with Cache-Control private", () => {
    const response = new Response("x", { headers: { "Cache-Control": "private, max-age=0" } });
    expect(responseMustNotBeStored(response)).toBe(true);
  });

  test("rejects caching responses that set cookies", () => {
    const response = new Response("x", { headers: { "Set-Cookie": "session=1" } });
    expect(responseMustNotBeStored(response)).toBe(true);
  });

  test("treats Next static chunks as cacheable assets", () => {
    const url = new URL(`${ORIGIN}/_next/static/chunks/main.js`);
    expect(isStaticAssetRequest(url)).toBe(true);
    const request = req("/_next/static/chunks/main.js", { method: "GET" });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "cache-first-static" });
  });

  test("navigation uses offline shell strategy without runtime HTML cache", () => {
    const request = req("/vault/note.md", { method: "GET", mode: "navigate" });
    expect(isNavigationRequest(request)).toBe(true);
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "navigation-offline-shell" });
  });

  test("cross-origin requests are network-only", () => {
    const request = new Request("https://cdn.example.com/_next/static/chunk.js");
    expect(isSameOriginRequest(ORIGIN, new URL(request.url))).toBe(false);
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "network-only" });
  });

  test("generic same-origin GET (non-static, non-navigate) is network-only", () => {
    const request = req("/some-data.json", { method: "GET" });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "network-only" });
  });

  test("precache list avoids API paths", () => {
    for (const path of PRECACHE_URLS) {
      expect(path.startsWith("/api/")).toBe(false);
    }
  });

  test("cache name includes build id", () => {
    expect(buildSwCacheName("abc123")).toBe("agentmem-shell-abc123");
  });

  test("precaches the functional offline workspace shell", () => {
    expect(PRECACHE_URLS).toContain(OFFLINE_WORKSPACE_URL);
    expect(offlineNavigationShellUrl()).toBe(OFFLINE_WORKSPACE_URL);
    expect(isPrecachedShellAssetPath("/offline")).toBe(true);
    const request = req("/offline", { method: "GET" });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "cache-first-static" });
  });

  test("workspace navigations use offline shell strategy not static cache of RSC HTML", () => {
    const request = req("/vault/notes/idea.md", { method: "GET", mode: "navigate" });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "navigation-offline-shell" });
  });

  test("offline workspace with note query is still a precached shell asset", () => {
    const request = req("/offline?note=notes%2Fidea.md", { method: "GET" });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "cache-first-static" });
    expect(offlineWorkspaceShellCacheQuery()).toEqual({ ignoreSearch: true });
  });

  test("offline note navigations use offline shell strategy", () => {
    const request = req("/offline?note=notes%2Fidea.md", {
      method: "GET",
      mode: "navigate",
    });
    expect(classifySwFetch(request, ORIGIN)).toEqual({ type: "navigation-offline-shell" });
  });
});