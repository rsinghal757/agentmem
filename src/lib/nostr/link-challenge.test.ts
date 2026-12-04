import { describe, expect, test } from "bun:test";
import { MemoryNostrSigner } from "./signers/memory-signer";
import {
  buildLinkAuthEventTemplate,
  createLinkChallenge,
  verifyLinkSignature,
} from "./link-challenge";

describe("Nostr link challenge verification", () => {
  test("accepts valid signed auth event", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const template = buildLinkAuthEventTemplate(
      challenge,
      Math.floor(challenge.issuedAtMs / 1000),
    );
    const signed = await signer.signEvent(template);
    const result = verifyLinkSignature(signed, challenge, challenge.issuedAtMs + 1000);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pubkeyHex).toBe(await signer.getPublicKey());
    }
  });

  test("rejects expired challenges", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 1000, 0);
    const template = buildLinkAuthEventTemplate(challenge, 1);
    const signed = await signer.signEvent(template);
    const result = verifyLinkSignature(signed, challenge, challenge.expiresAtMs + 1);
    expect(result).toEqual({ ok: false, reason: "challenge_expired" });
  });

  test("rejects replay after consume flag", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, Date.now());
    const template = buildLinkAuthEventTemplate(
      challenge,
      Math.floor(challenge.issuedAtMs / 1000),
    );
    const signed = await signer.signEvent(template);
    const consumed = { ...challenge, consumedAtMs: Date.now() };
    const result = verifyLinkSignature(signed, consumed, challenge.issuedAtMs + 100);
    expect(result).toEqual({ ok: false, reason: "challenge_consumed" });
  });
});