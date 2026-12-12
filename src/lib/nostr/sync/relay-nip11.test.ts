import { afterEach, describe, expect, test } from "bun:test";
import {
  clearRelayNip11CacheForTests,
  effectiveRelayPageLimit,
  lookupRelayMaxLimit,
  relayUrlToHttpInfoUrl,
  setInjectedRelayMaxLimitForTests,
  setNip11FetchForTests,
} from "./relay-nip11";

describe("relay NIP-11 max_limit lookup", () => {
  afterEach(() => {
    clearRelayNip11CacheForTests();
  });

  test("maps ws(s) relay URLs to http(s) info URLs", () => {
    expect(relayUrlToHttpInfoUrl("wss://relay.example/")).toBe("https://relay.example/");
    expect(relayUrlToHttpInfoUrl("ws://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  });

  test("effectiveRelayPageLimit uses min(requested, max_limit)", () => {
    expect(effectiveRelayPageLimit(200, 5)).toBe(5);
    expect(effectiveRelayPageLimit(10, 50)).toBe(10);
    expect(effectiveRelayPageLimit(10, null)).toBe(10);
  });

  test("fetches limitation.max_limit with Accept: application/nostr+json", async () => {
    let sawAccept = false;
    setNip11FetchForTests(async (_url, init) => {
      const headers = new Headers(init?.headers);
      sawAccept = headers.get("accept") === "application/nostr+json";
      return Response.json({
        name: "test",
        limitation: { max_limit: 42 },
      });
    });
    const result = await lookupRelayMaxLimit("wss://relay.test/");
    expect(sawAccept).toBe(true);
    expect(result).toEqual({ maxLimit: 42, source: "nip11" });
    // Cached
    setNip11FetchForTests(async () => {
      throw new Error("should not refetch");
    });
    expect(await lookupRelayMaxLimit("wss://relay.test/")).toEqual({
      maxLimit: 42,
      source: "nip11",
    });
  });

  test("timeout / network failure returns unavailable without throwing", async () => {
    setNip11FetchForTests(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new Error("slow");
    });
    const result = await lookupRelayMaxLimit("ws://slow.relay", { timeoutMs: 5 });
    expect(result.maxLimit).toBeNull();
    expect(["timeout", "unavailable"]).toContain(result.source);
  });

  test("injected max_limit overrides network", async () => {
    setInjectedRelayMaxLimitForTests("ws://inject.relay", 7);
    setNip11FetchForTests(async () => {
      throw new Error("unused");
    });
    expect(await lookupRelayMaxLimit("ws://inject.relay")).toEqual({
      maxLimit: 7,
      source: "injected",
    });
  });
});
