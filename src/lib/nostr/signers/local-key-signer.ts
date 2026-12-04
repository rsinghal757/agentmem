import type { EventTemplate, VerifiedEvent } from "nostr-tools";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { hexToBytes } from "nostr-tools/utils";
import type { NostrSigner } from "@/types/nostr-signer";
import {
  clearLocalNostrKeyRecord,
  readLocalNostrKeyRecord,
  writeLocalNostrKeyRecord,
  type LocalKeyStorageDriver,
} from "../local-key-storage";
import { nip44WithSecretKey } from "../nip44-adapters";

function defaultBrowserDriver(): LocalKeyStorageDriver | null {
  if (typeof globalThis.localStorage === "undefined") return null;
  return globalThis.localStorage;
}

/**
 * Browser-stored secp256k1 key. Private material stays in localStorage only.
 */
export class LocalKeyNostrSigner implements NostrSigner {
  readonly kind = "local-key" as const;

  private secretKey: Uint8Array | null = null;

  constructor(
    private readonly driver: LocalKeyStorageDriver | null = defaultBrowserDriver(),
  ) {}

  static fromSecretKey(
    secretKey: Uint8Array,
    options?: { persist?: boolean; acknowledgedRisk?: boolean; driver?: LocalKeyStorageDriver },
  ): LocalKeyNostrSigner {
    const signer = new LocalKeyNostrSigner(options?.driver ?? defaultBrowserDriver());
    signer.secretKey = secretKey;
    if (options?.persist && signer.driver) {
      writeLocalNostrKeyRecord(signer.driver, secretKey, options.acknowledgedRisk ?? true);
    }
    return signer;
  }

  async loadFromStorage(): Promise<boolean> {
    if (!this.driver) return false;
    const record = readLocalNostrKeyRecord(this.driver);
    if (!record) return false;
    this.secretKey = hexToBytes(record.secretHex);
    return true;
  }

  private requireSecretKey(): Uint8Array {
    if (!this.secretKey) {
      throw new Error("Local Nostr key is not loaded");
    }
    return this.secretKey;
  }

  async getPublicKey(): Promise<string> {
    return getPublicKey(this.requireSecretKey());
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return finalizeEvent(event, this.requireSecretKey());
  }

  async nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string> {
    const { encrypt } = nip44WithSecretKey(this.requireSecretKey(), peerPubkeyHex);
    return encrypt(plaintext);
  }

  async nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string> {
    const { decrypt } = nip44WithSecretKey(this.requireSecretKey(), peerPubkeyHex);
    return decrypt(ciphertext);
  }

  async disconnect(): Promise<void> {
    this.secretKey = null;
    if (this.driver) {
      clearLocalNostrKeyRecord(this.driver);
    }
  }
}