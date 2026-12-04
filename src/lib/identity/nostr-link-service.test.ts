import { describe, expect, test, afterEach } from "bun:test";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import {
  completeNostrLink,
  issueNostrLinkChallenge,
  getNostrLinkStatus,
} from "./nostr-link-service";
import {
  setNostrIdentityLinkStore,
  setNostrLinkChallengeStore,
} from "./nostr-stores";
import { MemoryNostrIdentityLinkStore } from "./nostr-link-memory-store";
import { MemoryNostrLinkChallengeStore } from "./nostr-link-challenge-store";

describe("Nostr link service", () => {
  afterEach(() => {
    setNostrIdentityLinkStore(null);
    setNostrLinkChallengeStore(null);
  });

  test("links pubkey after signed challenge and blocks replay", async () => {
    setNostrIdentityLinkStore(new MemoryNostrIdentityLinkStore());
    setNostrLinkChallengeStore(new MemoryNostrLinkChallengeStore());

    const signer = MemoryNostrSigner.generate();
    const clerkUserId = "user_test";

    const challenge = await issueNostrLinkChallenge(clerkUserId);
    const signed = await signer.signEvent(challenge.eventTemplate);

    const linked = await completeNostrLink(clerkUserId, signed);
    expect(linked.pubkeyHex).toBe(await signer.getPublicKey());

    const status = await getNostrLinkStatus(clerkUserId);
    expect(status.linked).toBe(true);

    await expect(completeNostrLink(clerkUserId, signed)).rejects.toThrow(
      "challenge_consumed",
    );
  });

  test("rejects challenge for different clerk user (other user's nonce)", async () => {
    setNostrLinkChallengeStore(new MemoryNostrLinkChallengeStore());
    const signer = MemoryNostrSigner.generate();
    const issued = await issueNostrLinkChallenge("user_a");
    const signed = await signer.signEvent(issued.eventTemplate);
    await expect(completeNostrLink("user_b", signed)).rejects.toThrow(
      "challenge_user_mismatch",
    );
  });

  test("links event pubkey as the stored nostr key", async () => {
    setNostrIdentityLinkStore(new MemoryNostrIdentityLinkStore());
    setNostrLinkChallengeStore(new MemoryNostrLinkChallengeStore());
    const signer = MemoryNostrSigner.generate();
    const clerkUserId = "user_pubkey";
    const issued = await issueNostrLinkChallenge(clerkUserId);
    const signed = await signer.signEvent(issued.eventTemplate);
    const { pubkeyHex } = await completeNostrLink(clerkUserId, signed);
    expect(pubkeyHex).toBe(await signer.getPublicKey());
    const status = await getNostrLinkStatus(clerkUserId);
    expect(status.linked).toBe(true);
    if (status.linked) {
      expect(status.pubkeyHex).toBe(pubkeyHex);
    }
  });
});