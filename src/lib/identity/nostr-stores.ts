import type { NostrIdentityLinkStore } from "@/types/nostr-identity-link";
import type { NostrLinkChallengeStore } from "./nostr-link-challenge-store";
import { DatabaseNostrIdentityLinkStore } from "./nostr-link-database-store";
import { MemoryNostrIdentityLinkStore } from "./nostr-link-memory-store";
import { DatabaseNostrLinkChallengeStore } from "./nostr-link-challenge-database-store";

let linkStore: NostrIdentityLinkStore | null = null;
let challengeStore: NostrLinkChallengeStore | null = null;

export function getNostrIdentityLinkStore(): NostrIdentityLinkStore {
  if (!linkStore) {
    linkStore = new DatabaseNostrIdentityLinkStore();
  }
  return linkStore;
}

export function setNostrIdentityLinkStore(store: NostrIdentityLinkStore | null): void {
  linkStore = store;
}

export function getNostrLinkChallengeStore(): NostrLinkChallengeStore {
  if (!challengeStore) {
    challengeStore = new DatabaseNostrLinkChallengeStore();
  }
  return challengeStore;
}

export function setNostrLinkChallengeStore(store: NostrLinkChallengeStore | null): void {
  challengeStore = store;
}

/** Test fallback when PostgreSQL is not configured. */
export function createMemoryNostrIdentityLinkStore(): NostrIdentityLinkStore {
  return new MemoryNostrIdentityLinkStore();
}