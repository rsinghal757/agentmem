import type { NostrLinkChallengeRecord } from "@/lib/nostr/link-challenge";

export interface NostrLinkChallengeStore {
  save(challenge: NostrLinkChallengeRecord): Promise<void>;
  getByNonce(nonce: string): Promise<NostrLinkChallengeRecord | null>;
  /**
   * Atomically mark a challenge consumed when it is unused and not expired.
   * Returns null when the nonce is unknown, already consumed, or past expiry.
   */
  consume(nonce: string, consumedAtMs: number): Promise<NostrLinkChallengeRecord | null>;
}

export class MemoryNostrLinkChallengeStore implements NostrLinkChallengeStore {
  private readonly records = new Map<string, NostrLinkChallengeRecord>();

  async save(challenge: NostrLinkChallengeRecord): Promise<void> {
    this.records.set(challenge.nonce, { ...challenge });
  }

  async getByNonce(nonce: string): Promise<NostrLinkChallengeRecord | null> {
    const found = this.records.get(nonce);
    return found ? { ...found } : null;
  }

  async consume(nonce: string, consumedAtMs: number): Promise<NostrLinkChallengeRecord | null> {
    const current = this.records.get(nonce);
    if (!current || current.consumedAtMs != null || consumedAtMs > current.expiresAtMs) {
      return null;
    }
    const updated = { ...current, consumedAtMs };
    this.records.set(nonce, updated);
    return updated;
  }
}