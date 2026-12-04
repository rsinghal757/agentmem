import type { NostrLinkChallengeRecord } from "@/lib/nostr/link-challenge";

export interface NostrLinkChallengeStore {
  save(challenge: NostrLinkChallengeRecord): Promise<void>;
  get(id: string): Promise<NostrLinkChallengeRecord | null>;
  consume(id: string, consumedAtMs: number): Promise<NostrLinkChallengeRecord | null>;
}

export class MemoryNostrLinkChallengeStore implements NostrLinkChallengeStore {
  private readonly records = new Map<string, NostrLinkChallengeRecord>();

  async save(challenge: NostrLinkChallengeRecord): Promise<void> {
    this.records.set(challenge.id, { ...challenge });
  }

  async get(id: string): Promise<NostrLinkChallengeRecord | null> {
    const found = this.records.get(id);
    return found ? { ...found } : null;
  }

  async consume(id: string, consumedAtMs: number): Promise<NostrLinkChallengeRecord | null> {
    const current = this.records.get(id);
    if (!current || current.consumedAtMs != null) {
      return null;
    }
    const updated = { ...current, consumedAtMs };
    this.records.set(id, updated);
    return updated;
  }
}