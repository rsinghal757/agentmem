import type { EventTemplate, VerifiedEvent } from "nostr-tools";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { NostrSigner } from "@/types/nostr-signer";
import { nip44WithSecretKey } from "../nip44-adapters";

/**
 * In-memory signer for contract tests and deterministic harnesses.
 * Secret key never leaves the process heap.
 */
export class MemoryNostrSigner implements NostrSigner {
  readonly kind = "memory" as const;

  constructor(private readonly secretKey: Uint8Array = generateSecretKey()) {}

  static generate(): MemoryNostrSigner {
    return new MemoryNostrSigner(generateSecretKey());
  }

  async getPublicKey(): Promise<string> {
    return getPublicKey(this.secretKey);
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return finalizeEvent(event, this.secretKey);
  }

  async nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string> {
    const { encrypt } = nip44WithSecretKey(this.secretKey, peerPubkeyHex);
    return encrypt(plaintext);
  }

  async nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string> {
    const { decrypt } = nip44WithSecretKey(this.secretKey, peerPubkeyHex);
    return decrypt(ciphertext);
  }

  async disconnect(): Promise<void> {
    /* no-op */
  }
}