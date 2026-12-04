import type { BunkerSigner } from "nostr-tools/nip46";
import { BunkerSigner as BunkerSignerImpl, parseBunkerInput } from "nostr-tools/nip46";
import { generateSecretKey } from "nostr-tools/pure";
import type { EventTemplate, VerifiedEvent } from "nostr-tools";
import type { NostrSigner } from "@/types/nostr-signer";

export type Nip46ConnectOptions = {
  onauth?: (url: string) => void;
  timeout?: number;
  authTimeout?: number;
};

/**
 * NIP-46 remote bunker signer. Closes the bunker session on disconnect.
 */
export class Nip46NostrSigner implements NostrSigner {
  readonly kind = "nip-46" as const;

  private constructor(private readonly bunker: BunkerSigner) {}

  static async connect(
    bunkerUrl: string,
    options: Nip46ConnectOptions = {},
  ): Promise<Nip46NostrSigner> {
    const parsed = await parseBunkerInput(bunkerUrl.trim());
    if (!parsed) {
      throw new Error("Invalid bunker URL or NIP-05 identifier");
    }
    const clientSecretKey = generateSecretKey();
    const bunker = BunkerSignerImpl.fromBunker(clientSecretKey, parsed, {
      onauth: options.onauth,
      timeout: options.timeout,
      authTimeout: options.authTimeout,
    });
    await bunker.connect();
    return new Nip46NostrSigner(bunker);
  }

  async getPublicKey(): Promise<string> {
    return this.bunker.getPublicKey();
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return this.bunker.signEvent(event);
  }

  async nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string> {
    return this.bunker.nip44Encrypt(peerPubkeyHex, plaintext);
  }

  async nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string> {
    return this.bunker.nip44Decrypt(peerPubkeyHex, ciphertext);
  }

  async disconnect(): Promise<void> {
    await this.bunker.close();
  }
}