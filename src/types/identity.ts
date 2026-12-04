/** Resolved authenticated principal (hosted Clerk user id today). */
export interface IdentityRecord {
  userId: string;
  providerId: string;
}

/**
 * Authentication / identity resolution (Clerk today; Nostr signers in a later PR).
 */
export interface IdentityProvider {
  readonly id: string;
  /** Returns null when the request is unauthenticated. */
  resolveUserId(): Promise<string | null>;
}