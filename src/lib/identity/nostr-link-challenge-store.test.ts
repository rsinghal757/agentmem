import { describe, expect, test } from "bun:test";
import { createLinkChallenge } from "@/lib/nostr/link-challenge";
import { MemoryNostrLinkChallengeStore } from "./nostr-link-challenge-store";

describe("MemoryNostrLinkChallengeStore", () => {
  test("atomic consume allows only one winner", async () => {
    const store = new MemoryNostrLinkChallengeStore();
    const challenge = createLinkChallenge("user_a", 60_000, Date.now());
    await store.save(challenge);

    const first = await store.consume(challenge.nonce, Date.now());
    const second = await store.consume(challenge.nonce, Date.now());

    expect(first?.nonce).toBe(challenge.nonce);
    expect(second).toBeNull();
  });

  test("consume fails after expiry", async () => {
    const store = new MemoryNostrLinkChallengeStore();
    const challenge = createLinkChallenge("user_a", 1000, 0);
    await store.save(challenge);

    expect(await store.consume(challenge.nonce, challenge.expiresAtMs + 1)).toBeNull();
  });
});