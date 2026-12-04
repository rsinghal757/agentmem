import { describe, expect, test } from "bun:test";
import {
  shouldClearSwCacheOnUserChange,
  shouldRegisterServiceWorker,
} from "./cache-client";
import { AGENTMEM_CACHE_PREFIX } from "./cache-policy";

describe("cache client lifecycle", () => {
  test("skips service worker registration outside production", () => {
    expect(shouldRegisterServiceWorker("development")).toBe(false);
    expect(shouldRegisterServiceWorker("production")).toBe(true);
  });

  test("clears cache when user signs out", () => {
    expect(shouldClearSwCacheOnUserChange("user_a", null, true)).toBe(true);
  });

  test("clears cache when a different user signs in", () => {
    expect(shouldClearSwCacheOnUserChange("user_a", "user_b", true)).toBe(true);
  });

  test("does not clear on first session record", () => {
    expect(shouldClearSwCacheOnUserChange(null, "user_a", false)).toBe(false);
  });

  test("does not clear when user unchanged", () => {
    expect(shouldClearSwCacheOnUserChange("user_a", "user_a", true)).toBe(false);
  });

  test("agentmem cache prefix matches build-scoped names", () => {
    expect(`agentmem-shell-deadbeef`.startsWith(AGENTMEM_CACHE_PREFIX)).toBe(true);
  });
});