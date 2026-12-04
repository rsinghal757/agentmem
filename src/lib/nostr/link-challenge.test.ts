import { describe, expect, test } from "bun:test";
import type { EventTemplate } from "nostr-tools";
import { MemoryNostrSigner } from "./signers/memory-signer";
import {
  NOSTR_LINK_KIND,
  NOSTR_LINK_METHOD,
  NOSTR_LINK_URI,
  buildLinkAuthEventTemplate,
  createLinkChallenge,
  verifyLinkSignature,
} from "./link-challenge";

async function signChallenge(
  signer: MemoryNostrSigner,
  challenge: ReturnType<typeof createLinkChallenge>,
  overrides?: Partial<EventTemplate>,
) {
  const template = {
    ...buildLinkAuthEventTemplate(
      challenge,
      Math.floor(challenge.issuedAtMs / 1000),
    ),
    ...overrides,
  };
  if (overrides?.tags) {
    template.tags = overrides.tags;
  }
  return signer.signEvent(template);
}

describe("Nostr link challenge verification", () => {
  test("accepts valid signed auth event and returns signer pubkey", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const signed = await signChallenge(signer, challenge);
    const result = verifyLinkSignature(signed, challenge, challenge.issuedAtMs + 1000);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pubkeyHex).toBe(await signer.getPublicKey());
      expect(result.nonce).toBe(challenge.nonce);
    }
  });

  test("rejects wrong kind", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const signed = await signChallenge(signer, challenge, { kind: 1 });
    expect(verifyLinkSignature(signed, challenge, challenge.issuedAtMs + 100)).toEqual({
      ok: false,
      reason: "invalid_kind",
    });
  });

  test("rejects wrong URL", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const signed = await signChallenge(signer, challenge, {
      tags: [
        ["u", "https://evil.example/link"],
        ["method", NOSTR_LINK_METHOD],
        ["nonce", challenge.nonce],
      ],
    });
    expect(verifyLinkSignature(signed, challenge, challenge.issuedAtMs + 100)).toEqual({
      ok: false,
      reason: "invalid_uri",
    });
  });

  test("rejects expired challenge window", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 1000, 0);
    const signed = await signChallenge(signer, challenge, {
      created_at: 1,
    });
    expect(verifyLinkSignature(signed, challenge, challenge.expiresAtMs + 1)).toEqual({
      ok: false,
      reason: "challenge_expired",
    });
  });

  test("rejects reused nonce after consume flag", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, Date.now());
    const signed = await signChallenge(signer, challenge);
    const consumed = { ...challenge, consumedAtMs: Date.now() };
    expect(verifyLinkSignature(signed, consumed, challenge.issuedAtMs + 100)).toEqual({
      ok: false,
      reason: "challenge_consumed",
    });
  });

  test("rejects bad signature", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const signed = await signChallenge(signer, challenge);
    const badSig = {
      id: signed.id,
      sig: "0".repeat(128),
      kind: signed.kind,
      pubkey: signed.pubkey,
      created_at: signed.created_at,
      tags: signed.tags.map((tag) => [...tag]),
      content: signed.content,
    };
    expect(verifyLinkSignature(badSig, challenge, challenge.issuedAtMs + 100)).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
  });

  test("rejects nonce tag mismatch", async () => {
    const signer = MemoryNostrSigner.generate();
    const challenge = createLinkChallenge("user_clerk", 60_000, 1_700_000_000_000);
    const signed = await signChallenge(signer, challenge, {
      tags: [
        ["u", NOSTR_LINK_URI],
        ["method", NOSTR_LINK_METHOD],
        ["nonce", "aa".repeat(32)],
      ],
    });
    expect(verifyLinkSignature(signed, challenge, challenge.issuedAtMs + 100)).toEqual({
      ok: false,
      reason: "nonce_mismatch",
    });
  });

  test("requires kind 27235 constant on happy path template", () => {
    const challenge = createLinkChallenge("user", 1000, 0);
    expect(buildLinkAuthEventTemplate(challenge, 0).kind).toBe(NOSTR_LINK_KIND);
  });
});