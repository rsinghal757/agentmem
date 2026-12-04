import { describe, expect, test } from "bun:test";
import {
  isNavigationRequest,
  isStaticAssetRequest,
  mustNotCacheRequest,
  PRECACHE_URLS,
} from "./cache-policy";

function req(url: string, init?: RequestInit & { mode?: RequestMode }): Request {
  return new Request(`https://app.example${url}`, init);
}

describe("service worker cache policy", () => {
  test("never caches API routes", () => {
    const request = req("/api/vault/files?path=", { method: "GET" });
    const url = new URL(request.url);
    expect(mustNotCacheRequest(request, url)).toBe(true);
  });

  test("does not cache mutating requests", () => {
    const request = req("/vault/note", { method: "POST" });
    const url = new URL(request.url);
    expect(mustNotCacheRequest(request, url)).toBe(true);
  });

  test("treats Next static chunks as cacheable assets", () => {
    const url = new URL("https://app.example/_next/static/chunks/main.js");
    expect(isStaticAssetRequest(url)).toBe(true);
  });

  test("navigation requests are detected", () => {
    const request = req("/vault/note.md", { method: "GET", mode: "navigate" });
    expect(isNavigationRequest(request)).toBe(true);
  });

  test("precache list avoids API paths", () => {
    for (const path of PRECACHE_URLS) {
      expect(path.startsWith("/api/")).toBe(false);
    }
  });
});