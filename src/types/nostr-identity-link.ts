export type NostrIdentityLink = {
  clerkUserId: string;
  pubkeyHex: string;
  linkedAt: Date;
};

export interface NostrIdentityLinkStore {
  saveLink(clerkUserId: string, pubkeyHex: string): Promise<NostrIdentityLink>;
  getLinkForClerkUser(clerkUserId: string): Promise<NostrIdentityLink | null>;
  getLinkForPubkey(pubkeyHex: string): Promise<NostrIdentityLink | null>;
  deleteLinkForClerkUser(clerkUserId: string): Promise<void>;
}