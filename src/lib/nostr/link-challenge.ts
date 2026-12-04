import { bytesToHex } from "nostr-tools/utils";
import type { EventTemplate } from "nostr-tools";
import type { Event, VerifiedEvent } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

export const NOSTR_LINK_KIND = 27235 as const;
export const NOSTR_LINK_URI = "https://0xmem.app/api/identity/nostr/link";
export const NOSTR_LINK_METHOD = "POST";

export type NostrLinkChallengeRecord = {
  /** Primary key — bound in the signed link event's `nonce` tag. */
  nonce: string;
  clerkUserId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  consumedAtMs: number | null;
};

export function createLinkChallenge(
  clerkUserId: string,
  ttlMs: number,
  nowMs = Date.now(),
): NostrLinkChallengeRecord {
  const nonce = bytesToHex(cryptoRandomBytes(16));
  return {
    nonce,
    clerkUserId,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    consumedAtMs: null,
  };
}

export function buildLinkAuthEventTemplate(
  challenge: NostrLinkChallengeRecord,
  nowSec = Math.floor(Date.now() / 1000),
): EventTemplate {
  return {
    kind: NOSTR_LINK_KIND,
    created_at: nowSec,
    tags: [
      ["u", NOSTR_LINK_URI],
      ["method", NOSTR_LINK_METHOD],
      ["nonce", challenge.nonce],
    ],
    content: "",
  };
}

function cryptoRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export type VerifyLinkSignatureResult =
  | { ok: true; pubkeyHex: string; nonce: string }
  | { ok: false; reason: string };

export const LINK_CHALLENGE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function verifyLinkSignature(
  signed: Event,
  challenge: NostrLinkChallengeRecord,
  nowMs = Date.now(),
): VerifyLinkSignatureResult {
  if (signed.kind !== NOSTR_LINK_KIND) {
    return { ok: false, reason: "invalid_kind" };
  }

  const tag = (name: string) => signed.tags.find((t) => t[0] === name)?.[1];

  if (tag("u") !== NOSTR_LINK_URI) {
    return { ok: false, reason: "invalid_uri" };
  }
  if (tag("method") !== NOSTR_LINK_METHOD) {
    return { ok: false, reason: "invalid_method" };
  }
  if (tag("nonce") !== challenge.nonce) {
    return { ok: false, reason: "nonce_mismatch" };
  }

  if (challenge.consumedAtMs != null) {
    return { ok: false, reason: "challenge_consumed" };
  }

  if (nowMs > challenge.expiresAtMs) {
    return { ok: false, reason: "challenge_expired" };
  }

  const createdMs = signed.created_at * 1000;
  if (createdMs > challenge.expiresAtMs + LINK_CHALLENGE_CLOCK_SKEW_MS) {
    return { ok: false, reason: "event_too_late" };
  }
  if (createdMs < challenge.issuedAtMs - LINK_CHALLENGE_CLOCK_SKEW_MS) {
    return { ok: false, reason: "event_too_early" };
  }

  if (!verifyEvent(signed as VerifiedEvent)) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true, pubkeyHex: signed.pubkey.toLowerCase(), nonce: challenge.nonce };
}

/** Prefix for nostr-backed identity user ids (local / linked resolution). */
export function nostrUserIdFromPubkey(pubkeyHex: string): string {
  return `nostr:${pubkeyHex.toLowerCase()}`;
}