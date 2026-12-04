import { describe, expect, test } from "bun:test";
import { NostrIdentityProvider } from "./nostr-provider";

describe("NostrIdentityProvider", () => {
  test("prefixes nostr pubkey as user id", async () => {
    const provider = new NostrIdentityProvider(async () => "abcd".repeat(16));
    expect(await provider.resolveUserId()).toBe(`nostr:${"abcd".repeat(16)}`);
    expect(provider.id).toBe("nostr");
  });

  test("returns null without pubkey", async () => {
    const provider = new NostrIdentityProvider(async () => null);
    expect(await provider.resolveUserId()).toBeNull();
  });
});