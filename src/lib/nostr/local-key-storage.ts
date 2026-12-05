import { decode, nsecEncode } from "nostr-tools/nip19";
import { getPublicKey } from "nostr-tools/pure";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";

export const LOCAL_NOSTR_KEY_STORAGE_KEY = "0xmem.nostr.local-secret";

// Signing keys stay here (separate from vault encryption key — see src/lib/crypto/vault-key-storage.ts).

export type LocalNostrKeyRecord = {
  /** Hex-encoded private key — never transmitted to servers. */
  secretHex: string;
  createdAt: string;
  /** User acknowledged loss-of-key warning. */
  acknowledgedRisk: boolean;
};

/** Throws when the secret cannot produce a valid secp256k1 pubkey. */
export function validateImportableSecretKey(secretKey: Uint8Array): string {
  try {
    return getPublicKey(secretKey);
  } catch {
    throw new Error("Invalid secp256k1 secret key");
  }
}

export function parseImportedNsec(input: string): Uint8Array {
  const trimmed = input.trim();
  if (trimmed.startsWith("nsec")) {
    const decoded = decode(trimmed);
    if (decoded.type !== "nsec") {
      throw new Error("Expected nsec bech32 key");
    }
    return decoded.data;
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return hexToBytes(trimmed);
  }
  throw new Error("Import must be nsec1… or 64-char hex");
}

export function encodeSecretForExport(secretKey: Uint8Array): string {
  return nsecEncode(secretKey);
}

export type LocalKeyStorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function readLocalNostrKeyRecord(
  driver: LocalKeyStorageDriver,
): LocalNostrKeyRecord | null {
  const raw = driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as LocalNostrKeyRecord;
    if (
      typeof parsed.secretHex !== "string" ||
      !/^[0-9a-f]{64}$/i.test(parsed.secretHex) ||
      parsed.acknowledgedRisk !== true
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function hasLocalNostrKeyRecord(driver: LocalKeyStorageDriver): boolean {
  return readLocalNostrKeyRecord(driver) != null;
}

export function readPersistedPubkeyHex(driver: LocalKeyStorageDriver): string | null {
  const record = readLocalNostrKeyRecord(driver);
  if (!record) return null;
  return getPublicKey(hexToBytes(record.secretHex));
}

export function exportPersistedNsec(driver: LocalKeyStorageDriver): string | null {
  const record = readLocalNostrKeyRecord(driver);
  if (!record) return null;
  return encodeSecretForExport(hexToBytes(record.secretHex));
}

/** Ensures the key currently in storage still matches what the user confirmed against. */
export function assertPersistedPubkeyMatches(
  driver: LocalKeyStorageDriver,
  expectedPubkeyHex: string,
): void {
  const current = readPersistedPubkeyHex(driver);
  if (!current) {
    throw new Error("local_key_not_stored");
  }
  if (current !== expectedPubkeyHex.toLowerCase()) {
    throw new Error("local_key_storage_changed");
  }
}

export function assertCanPersistLocalKey(
  driver: LocalKeyStorageDriver,
  replaceExisting: boolean,
): void {
  if (hasLocalNostrKeyRecord(driver) && !replaceExisting) {
    throw new Error("local_key_already_stored");
  }
}

export type WriteLocalNostrKeyOptions = {
  replaceExisting?: boolean;
  /** Required when replacing — must match the pubkey read from storage at confirm time. */
  expectedExistingPubkey?: string;
};

export function writeLocalNostrKeyRecord(
  driver: LocalKeyStorageDriver,
  secretKey: Uint8Array,
  acknowledgedRisk: boolean,
  options?: WriteLocalNostrKeyOptions,
): void {
  if (!acknowledgedRisk) {
    throw new Error("Risk acknowledgement required before storing a local key");
  }
  const replaceExisting = options?.replaceExisting ?? false;
  assertCanPersistLocalKey(driver, replaceExisting);
  if (replaceExisting) {
    if (!options?.expectedExistingPubkey) {
      throw new Error("expected_existing_pubkey_required");
    }
    assertPersistedPubkeyMatches(driver, options.expectedExistingPubkey);
  }
  validateImportableSecretKey(secretKey);
  const record: LocalNostrKeyRecord = {
    secretHex: bytesToHex(secretKey),
    createdAt: new Date().toISOString(),
    acknowledgedRisk: true,
  };
  driver.setItem(LOCAL_NOSTR_KEY_STORAGE_KEY, JSON.stringify(record));
}

export function clearLocalNostrKeyRecord(
  driver: LocalKeyStorageDriver,
  options?: { expectedExistingPubkey?: string },
): void {
  if (options?.expectedExistingPubkey) {
    assertPersistedPubkeyMatches(driver, options.expectedExistingPubkey);
  }
  driver.removeItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
}