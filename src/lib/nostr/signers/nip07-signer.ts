import type { EventTemplate, VerifiedEvent } from "nostr-tools";
import type { WindowNostr } from "nostr-tools/nip07";
import type { NostrSigner } from "@/types/nostr-signer";
import { nip44WithWindowNostr } from "../nip44-adapters";

function getWindowNostr(): WindowNostr | null {
  if (typeof window === "undefined") return null;
  return window.nostr ?? null;
}

/** NIP-07 browser extension signer (`window.nostr`). */
export class Nip07NostrSigner implements NostrSigner {
  readonly kind = "nip-07" as const;

  static isAvailable(): boolean {
    return getWindowNostr() != null;
  }

  private requireNostr(): WindowNostr {
    const nostr = getWindowNostr();
    if (!nostr) {
      throw new Error("NIP-07 extension not available");
    }
    return nostr;
  }

  async getPublicKey(): Promise<string> {
    return this.requireNostr().getPublicKey();
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return this.requireNostr().signEvent(event);
  }

  async nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string> {
    return nip44WithWindowNostr(
      this.requireNostr(),
      peerPubkeyHex,
      plaintext,
      "encrypt",
    );
  }

  async nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string> {
    return nip44WithWindowNostr(
      this.requireNostr(),
      peerPubkeyHex,
      "",
      "decrypt",
      ciphertext,
    );
  }

  async disconnect(): Promise<void> {
    /* extension session is managed by the user */
  }
}