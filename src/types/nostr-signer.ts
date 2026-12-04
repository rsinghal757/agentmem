import type { EventTemplate, VerifiedEvent } from "nostr-tools";

/** How the signing key is accessed (never sent to 0xMem servers). */
export type NostrSignerKind = "memory" | "local-key" | "nip-07" | "nip-46";

/**
 * Application signer boundary (NIP-07 / local key / NIP-46 / in-memory for tests).
 * NIP-44 hooks are included for vault encryption work in PR 08.
 */
export interface NostrSigner {
  readonly kind: NostrSignerKind;
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<VerifiedEvent>;
  nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string>;
  nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string>;
  /** Release remote sessions or extension listeners where applicable. */
  disconnect(): Promise<void>;
}