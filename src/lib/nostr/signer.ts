import type { NostrSigner } from "@/types/nostr-signer";

let activeSigner: NostrSigner | null = null;

/** Active browser signer session (client). Injectable in tests via {@link setNostrSigner}. */
export function getNostrSigner(): NostrSigner | null {
  return activeSigner;
}

export function setNostrSigner(signer: NostrSigner | null): void {
  activeSigner = signer;
}