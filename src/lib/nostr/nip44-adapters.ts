import * as nip44 from "nostr-tools/nip44";
import { hexToBytes } from "nostr-tools/utils";
import type { WindowNostr } from "nostr-tools/nip07";

/** NIP-44 v2 encrypt/decrypt using a local secp256k1 secret key. */
export function nip44WithSecretKey(
  secretKey: Uint8Array,
  peerPubkeyHex: string,
): {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
} {
  const conversationKey = nip44.getConversationKey(secretKey, peerPubkeyHex);
  return {
    encrypt: (plaintext: string) => nip44.encrypt(plaintext, conversationKey),
    decrypt: (ciphertext: string) => nip44.decrypt(ciphertext, conversationKey),
  };
}

export async function nip44WithWindowNostr(
  nostr: WindowNostr,
  peerPubkeyHex: string,
  plaintext: string,
  mode: "encrypt" | "decrypt",
  ciphertext?: string,
): Promise<string> {
  if (!nostr.nip44) {
    throw new Error("NIP-07 extension does not expose NIP-44");
  }
  if (mode === "encrypt") {
    return nostr.nip44.encrypt(peerPubkeyHex, plaintext);
  }
  if (!ciphertext) {
    throw new Error("ciphertext required for decrypt");
  }
  return nostr.nip44.decrypt(peerPubkeyHex, ciphertext);
}

export function assertValidPubkeyHex(pubkey: string): void {
  if (!/^[0-9a-f]{64}$/i.test(pubkey)) {
    throw new Error("Invalid hex pubkey");
  }
}

export function normalizePubkeyHex(pubkey: string): string {
  assertValidPubkeyHex(pubkey);
  return pubkey.toLowerCase();
}

/** Decode nsec / npub for import helpers (throws on invalid input). */
export { hexToBytes };