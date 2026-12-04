import type { IdentityProvider } from "@/types/identity";
import { nostrUserIdFromPubkey } from "@/lib/nostr/link-challenge";

export type ResolveNostrPubkeyFn = () => Promise<string | null>;

/**
 * Resolves `nostr:<hex-pubkey>` when a signer pubkey is available.
 * Hosted API routes keep Clerk as the default {@link getIdentityProvider} implementation.
 */
export class NostrIdentityProvider implements IdentityProvider {
  readonly id = "nostr";

  constructor(private readonly resolvePubkey: ResolveNostrPubkeyFn) {}

  async resolveUserId(): Promise<string | null> {
    const pubkey = await this.resolvePubkey();
    if (!pubkey) {
      return null;
    }
    return nostrUserIdFromPubkey(pubkey);
  }
}