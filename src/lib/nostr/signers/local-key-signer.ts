import type { EventTemplate, VerifiedEvent } from "nostr-tools";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import type { NostrSigner } from "@/types/nostr-signer";
import { getActiveAccountStorageDriver } from "@/lib/account/account-scope";
import {
  clearLocalNostrKeyRecord,
  encodeSecretForExport,
  exportPersistedNsec as exportPersistedNsecFromStorage,
  hasLocalNostrKeyRecord,
  readLocalNostrKeySecret,
  readPersistedPubkeyHexSync as readPersistedPubkeyHexFromStorage,
  validateImportableSecretKey,
  writeLocalNostrKeyRecord,
  type LocalKeyStorageDriver,
} from "../local-key-storage";
import { nip44WithSecretKey } from "../nip44-adapters";

function defaultBrowserDriver(): LocalKeyStorageDriver | null {
  // Only the active account's scoped driver — never fall back to unscoped
  // localStorage (that was the cross-account leak). Callers/tests that need a
  // custom backend pass `driver` explicitly.
  return getActiveAccountStorageDriver();
}

/**
 * Browser-stored secp256k1 key. Wrapped secret material never stored as plaintext hex.
 */
export class LocalKeyNostrSigner implements NostrSigner {
  readonly kind = "local-key" as const;

  private secretKey: Uint8Array | null = null;
  private persistedPubkeyHex: string | null = null;
  private pendingPersist: Promise<void> | null = null;
  /** True once this signer's key was written to / loaded from storage, so storage is authoritative. */
  private boundToStorage = false;

  constructor(
    private readonly driver: LocalKeyStorageDriver | null = defaultBrowserDriver(),
  ) {}

  static fromSecretKey(
    secretKey: Uint8Array,
    options?: {
      persist?: boolean;
      acknowledgedRisk?: boolean;
      driver?: LocalKeyStorageDriver;
      replaceExisting?: boolean;
      expectedExistingPubkey?: string;
      vaultKey?: Uint8Array | null;
    },
  ): LocalKeyNostrSigner {
    const pubkeyHex = validateImportableSecretKey(secretKey);
    const signer = new LocalKeyNostrSigner(options?.driver ?? defaultBrowserDriver());
    signer.secretKey = secretKey;
    signer.persistedPubkeyHex = pubkeyHex;
    if (options?.persist && signer.driver) {
      signer.pendingPersist = writeLocalNostrKeyRecord(
        signer.driver,
        secretKey,
        options.acknowledgedRisk ?? true,
        {
          replaceExisting: options.replaceExisting ?? false,
          expectedExistingPubkey: options.expectedExistingPubkey,
          vaultKey: options.vaultKey,
        },
      ).then(() => {
        signer.boundToStorage = true;
      });
    }
    return signer;
  }

  /** Persist and return a signer ready for storage-bound use (production import/generate). */
  static async createPersisted(
    secretKey: Uint8Array,
    options?: {
      acknowledgedRisk?: boolean;
      driver?: LocalKeyStorageDriver;
      replaceExisting?: boolean;
      expectedExistingPubkey?: string;
      vaultKey?: Uint8Array | null;
    },
  ): Promise<LocalKeyNostrSigner> {
    const signer = LocalKeyNostrSigner.fromSecretKey(secretKey, {
      ...options,
      persist: true,
      acknowledgedRisk: options?.acknowledgedRisk ?? true,
    });
    await signer.awaitPersistence();
    return signer;
  }

  async awaitPersistence(): Promise<void> {
    if (this.pendingPersist) {
      await this.pendingPersist;
    }
  }

  async loadFromStorage(options?: { vaultKey?: Uint8Array | null }): Promise<boolean> {
    if (!this.driver) return false;
    const secretKey = await readLocalNostrKeySecret(this.driver, {
      vaultKey: options?.vaultKey,
    });
    if (!secretKey) return false;
    try {
      validateImportableSecretKey(secretKey);
    } catch {
      clearLocalNostrKeyRecord(this.driver);
      return false;
    }
    this.secretKey = secretKey;
    this.persistedPubkeyHex = getPublicKey(secretKey);
    this.boundToStorage = true;
    return true;
  }

  private requireSecretKey(): Uint8Array {
    if (!this.secretKey) {
      throw new Error("Local Nostr key is not loaded");
    }
    return this.secretKey;
  }

  /**
   * Secret key for signing/encryption. When this signer is bound to storage, the persisted key
   * must still be the one in memory (another tab may have replaced or forgotten it).
   */
  private requireUsableSecretKey(): Uint8Array {
    const secretKey = this.requireSecretKey();
    if (this.boundToStorage && this.driver) {
      const storedPubkey = readPersistedPubkeyHexFromStorage(this.driver);
      if (!storedPubkey || storedPubkey !== getPublicKey(secretKey)) {
        throw new Error("local_key_storage_changed");
      }
    }
    return secretKey;
  }

  async getPublicKey(): Promise<string> {
    return getPublicKey(this.requireSecretKey());
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return finalizeEvent(event, this.requireUsableSecretKey());
  }

  async nip44Encrypt(peerPubkeyHex: string, plaintext: string): Promise<string> {
    const { encrypt } = nip44WithSecretKey(this.requireUsableSecretKey(), peerPubkeyHex);
    return encrypt(plaintext);
  }

  async nip44Decrypt(peerPubkeyHex: string, ciphertext: string): Promise<string> {
    const { decrypt } = nip44WithSecretKey(this.requireUsableSecretKey(), peerPubkeyHex);
    return decrypt(ciphertext);
  }

  /** End the in-memory session without deleting the persisted key. */
  async disconnect(): Promise<void> {
    this.secretKey = null;
    this.persistedPubkeyHex = null;
    this.boundToStorage = false;
  }

  /** Permanently remove the key from browser storage (destructive). */
  async forgetStoredKey(options?: { expectedExistingPubkey?: string }): Promise<void> {
    if (this.driver && hasLocalNostrKeyRecord(this.driver)) {
      if (!options?.expectedExistingPubkey) {
        throw new Error("expected_existing_pubkey_required");
      }
    }
    this.secretKey = null;
    this.persistedPubkeyHex = null;
    this.boundToStorage = false;
    if (this.driver) {
      clearLocalNostrKeyRecord(this.driver, {
        expectedExistingPubkey: options?.expectedExistingPubkey,
      });
    }
  }

  exportSecretNsec(): string | null {
    if (!this.secretKey) return null;
    return encodeSecretForExport(this.secretKey);
  }

  static hasPersistedKey(driver: LocalKeyStorageDriver): boolean {
    return hasLocalNostrKeyRecord(driver);
  }

  static exportPersistedNsec(driver: LocalKeyStorageDriver): Promise<string | null> {
    return exportPersistedNsecFromStorage(driver);
  }

  static readPersistedPubkeyHex(driver: LocalKeyStorageDriver): string | null {
    return readPersistedPubkeyHexFromStorage(driver);
  }
}