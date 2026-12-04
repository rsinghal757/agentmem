import type {
  NostrIdentityLink,
  NostrIdentityLinkStore,
} from "@/types/nostr-identity-link";

export class MemoryNostrIdentityLinkStore implements NostrIdentityLinkStore {
  private readonly byClerk = new Map<string, NostrIdentityLink>();
  private readonly byPubkey = new Map<string, NostrIdentityLink>();

  async saveLink(clerkUserId: string, pubkeyHex: string): Promise<NostrIdentityLink> {
    const normalized = pubkeyHex.toLowerCase();
    const existingPubkey = await this.getLinkForPubkey(normalized);
    if (existingPubkey && existingPubkey.clerkUserId !== clerkUserId) {
      throw new Error("pubkey_already_linked");
    }
    const link: NostrIdentityLink = {
      clerkUserId,
      pubkeyHex: normalized,
      linkedAt: new Date(),
    };
    const previous = this.byClerk.get(clerkUserId);
    if (previous) {
      this.byPubkey.delete(previous.pubkeyHex);
    }
    this.byClerk.set(clerkUserId, link);
    this.byPubkey.set(normalized, link);
    return link;
  }

  async getLinkForClerkUser(clerkUserId: string): Promise<NostrIdentityLink | null> {
    return this.byClerk.get(clerkUserId) ?? null;
  }

  async getLinkForPubkey(pubkeyHex: string): Promise<NostrIdentityLink | null> {
    return this.byPubkey.get(pubkeyHex.toLowerCase()) ?? null;
  }

  async deleteLinkForClerkUser(clerkUserId: string): Promise<void> {
    const existing = this.byClerk.get(clerkUserId);
    if (existing) {
      this.byPubkey.delete(existing.pubkeyHex);
      this.byClerk.delete(clerkUserId);
    }
  }
}