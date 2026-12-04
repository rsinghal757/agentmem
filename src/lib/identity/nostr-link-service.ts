import type { Event } from "nostr-tools";
import {
  createLinkChallenge,
  verifyLinkSignature,
  buildLinkAuthEventTemplate,
  type NostrLinkChallengeRecord,
} from "@/lib/nostr/link-challenge";
import {
  getNostrIdentityLinkStore,
  getNostrLinkChallengeStore,
} from "./nostr-stores";

export const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export async function issueNostrLinkChallenge(
  clerkUserId: string,
  ttlMs = DEFAULT_CHALLENGE_TTL_MS,
): Promise<{
  challengeId: string;
  expiresAt: string;
  eventTemplate: ReturnType<typeof buildLinkAuthEventTemplate>;
}> {
  const challenge = createLinkChallenge(clerkUserId, ttlMs);
  await getNostrLinkChallengeStore().save(challenge);
  return {
    challengeId: challenge.nonce,
    expiresAt: new Date(challenge.expiresAtMs).toISOString(),
    eventTemplate: buildLinkAuthEventTemplate(challenge),
  };
}

export async function completeNostrLink(
  clerkUserId: string,
  signed: Event,
): Promise<{ pubkeyHex: string }> {
  const nonce = signed.tags.find((t) => t[0] === "nonce")?.[1];
  if (!nonce) {
    throw new Error("missing_nonce");
  }

  const store = getNostrLinkChallengeStore();
  const challenge = await store.getByNonce(nonce);
  if (!challenge) {
    throw new Error("unknown_challenge");
  }
  if (challenge.clerkUserId !== clerkUserId) {
    throw new Error("challenge_user_mismatch");
  }

  const verification = verifyLinkSignature(signed, challenge);
  if (!verification.ok) {
    throw new Error(verification.reason);
  }

  const consumed = await store.consume(nonce, Date.now());
  if (!consumed) {
    throw new Error("challenge_consumed");
  }

  await getNostrIdentityLinkStore().saveLink(clerkUserId, verification.pubkeyHex);
  return { pubkeyHex: verification.pubkeyHex };
}

export async function getNostrLinkStatus(clerkUserId: string) {
  const link = await getNostrIdentityLinkStore().getLinkForClerkUser(clerkUserId);
  if (!link) {
    return { linked: false as const };
  }
  return {
    linked: true as const,
    pubkeyHex: link.pubkeyHex,
    linkedAt: link.linkedAt.toISOString(),
  };
}

export async function unlinkNostrIdentity(clerkUserId: string): Promise<void> {
  await getNostrIdentityLinkStore().deleteLinkForClerkUser(clerkUserId);
}

export type { NostrLinkChallengeRecord };