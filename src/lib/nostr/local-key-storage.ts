import { decode, nsecEncode } from "nostr-tools/nip19";
import { getPublicKey } from "nostr-tools/pure";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import {
  unwrapNostrSecretFromStorage,
  wrapNostrSecretForStorage,
} from "./local-nostr-key-crypto";

export const LOCAL_NOSTR_KEY_STORAGE_KEY = "0xmem.nostr.local-secret";

// Signing keys stay here (separate from vault encryption key — see src/lib/crypto/vault-key-storage.ts).

export type LocalNostrKeyRecordV1 = {
  /** Legacy plaintext hex — migrated on read. */
  secretHex: string;
  createdAt: string;
  acknowledgedRisk: boolean;
};

export type LocalNostrKeyRecordV2 = {
  version: 2;
  pubkeyHex: string;
  wrapMode: "vault" | "device";
  ivB64: string;
  ctB64: string;
  createdAt: string;
  acknowledgedRisk: boolean;
};

export type LocalNostrKeyRecord = LocalNostrKeyRecordV1 | LocalNostrKeyRecordV2;

/** @deprecated plaintext field exists only on legacy v1 records. */
export type { LocalNostrKeyRecordV1 as LocalNostrKeyRecordPlaintext };

export type LocalKeyStorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type ReadLocalNostrKeyOptions = {
  vaultKey?: Uint8Array | null;
};

function isLegacyPlaintextRecord(parsed: LocalNostrKeyRecord): parsed is LocalNostrKeyRecordV1 {
  return (
    typeof (parsed as LocalNostrKeyRecordV1).secretHex === "string" &&
    (parsed as LocalNostrKeyRecordV2).version !== 2
  );
}

function parseStoredRecord(raw: string): LocalNostrKeyRecord | null {
  try {
    return JSON.parse(raw) as LocalNostrKeyRecord;
  } catch {
    return null;
  }
}

function driverTag(driver: LocalKeyStorageDriver): object {
  return driver as object;
}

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

export function storedRecordContainsPlaintextSecretHex(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const parsed = parseStoredRecord(raw);
  if (!parsed) return false;
  if (isLegacyPlaintextRecord(parsed)) {
    return /^[0-9a-f]{64}$/i.test(parsed.secretHex);
  }
  return false;
}

async function migrateLegacyPlaintextRecord(
  driver: LocalKeyStorageDriver,
  record: LocalNostrKeyRecordV1,
  options?: ReadLocalNostrKeyOptions,
): Promise<LocalNostrKeyRecordV2> {
  const secretKey = hexToBytes(record.secretHex);
  const pubkeyHex = validateImportableSecretKey(secretKey);
  if (record.acknowledgedRisk !== true) {
    throw new Error("Risk acknowledgement required before storing a local key");
  }
  const wrapped = await wrapNostrSecretForStorage({
    driverTag: driverTag(driver),
    secretKey,
    pubkeyHex,
    vaultKey: options?.vaultKey,
  });
  const v2: LocalNostrKeyRecordV2 = {
    version: 2,
    pubkeyHex,
    wrapMode: wrapped.mode,
    ivB64: wrapped.ivB64,
    ctB64: wrapped.ctB64,
    createdAt: record.createdAt,
    acknowledgedRisk: true,
  };
  driver.setItem(LOCAL_NOSTR_KEY_STORAGE_KEY, JSON.stringify(v2));
  return v2;
}

export async function readLocalNostrKeySecret(
  driver: LocalKeyStorageDriver,
  options?: ReadLocalNostrKeyOptions,
): Promise<Uint8Array | null> {
  const raw = driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
  if (!raw) return null;
  const parsed = parseStoredRecord(raw);
  if (!parsed) return null;

  if (isLegacyPlaintextRecord(parsed)) {
    if (
      typeof parsed.secretHex !== "string" ||
      !/^[0-9a-f]{64}$/i.test(parsed.secretHex) ||
      parsed.acknowledgedRisk !== true
    ) {
      return null;
    }
    const migrated = await migrateLegacyPlaintextRecord(driver, parsed, options);
    return unwrapNostrSecretFromStorage({
      driverTag: driverTag(driver),
      pubkeyHex: migrated.pubkeyHex,
      ivB64: migrated.ivB64,
      ctB64: migrated.ctB64,
      mode: migrated.wrapMode,
      vaultKey: options?.vaultKey,
    });
  }

  if (parsed.version !== 2 || parsed.acknowledgedRisk !== true) {
    return null;
  }
  return unwrapNostrSecretFromStorage({
    driverTag: driverTag(driver),
    pubkeyHex: parsed.pubkeyHex,
    ivB64: parsed.ivB64,
    ctB64: parsed.ctB64,
    mode: parsed.wrapMode,
    vaultKey: options?.vaultKey,
  });
}

export async function readLocalNostrKeyRecord(
  driver: LocalKeyStorageDriver,
  options?: ReadLocalNostrKeyOptions,
): Promise<{ pubkeyHex: string; secretKey: Uint8Array } | null> {
  const secretKey = await readLocalNostrKeySecret(driver, options);
  if (!secretKey) return null;
  const pubkeyHex = getPublicKey(secretKey);
  return { pubkeyHex, secretKey };
}

export function hasLocalNostrKeyRecord(driver: LocalKeyStorageDriver): boolean {
  return driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY) != null;
}

export function readPersistedPubkeyHexSync(driver: LocalKeyStorageDriver): string | null {
  const raw = driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
  if (!raw) return null;
  const parsed = parseStoredRecord(raw);
  if (!parsed) return null;
  if (isLegacyPlaintextRecord(parsed)) {
    try {
      return getPublicKey(hexToBytes(parsed.secretHex));
    } catch {
      return null;
    }
  }
  if (parsed.version === 2) {
    return parsed.pubkeyHex;
  }
  return null;
}

export async function readPersistedPubkeyHex(
  driver: LocalKeyStorageDriver,
): Promise<string | null> {
  const legacy = driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
  if (legacy && storedRecordContainsPlaintextSecretHex(legacy)) {
    await readLocalNostrKeySecret(driver);
  }
  return readPersistedPubkeyHexSync(driver);
}

export async function exportPersistedNsec(
  driver: LocalKeyStorageDriver,
  options?: ReadLocalNostrKeyOptions,
): Promise<string | null> {
  const secret = await readLocalNostrKeySecret(driver, options);
  if (!secret) return null;
  return encodeSecretForExport(secret);
}

/** Ensures the key currently in storage still matches what the user confirmed against. */
export async function assertPersistedPubkeyMatches(
  driver: LocalKeyStorageDriver,
  expectedPubkeyHex: string,
): Promise<void> {
  const current = await readPersistedPubkeyHex(driver);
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
  vaultKey?: Uint8Array | null;
};

export async function writeLocalNostrKeyRecord(
  driver: LocalKeyStorageDriver,
  secretKey: Uint8Array,
  acknowledgedRisk: boolean,
  options?: WriteLocalNostrKeyOptions,
): Promise<void> {
  if (!acknowledgedRisk) {
    throw new Error("Risk acknowledgement required before storing a local key");
  }
  const replaceExisting = options?.replaceExisting ?? false;
  assertCanPersistLocalKey(driver, replaceExisting);
  if (replaceExisting) {
    if (!options?.expectedExistingPubkey) {
      throw new Error("expected_existing_pubkey_required");
    }
    await assertPersistedPubkeyMatches(driver, options.expectedExistingPubkey);
  }
  const pubkeyHex = validateImportableSecretKey(secretKey);
  const wrapped = await wrapNostrSecretForStorage({
    driverTag: driverTag(driver),
    secretKey,
    pubkeyHex,
    vaultKey: options?.vaultKey,
  });
  const record: LocalNostrKeyRecordV2 = {
    version: 2,
    pubkeyHex,
    wrapMode: wrapped.mode,
    ivB64: wrapped.ivB64,
    ctB64: wrapped.ctB64,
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
    const raw = driver.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
    if (!raw) {
      throw new Error("local_key_not_stored");
    }
    const parsed = parseStoredRecord(raw);
    const pubkey =
      parsed && isLegacyPlaintextRecord(parsed)
        ? getPublicKey(hexToBytes(parsed.secretHex))
        : parsed && (parsed as LocalNostrKeyRecordV2).version === 2
          ? (parsed as LocalNostrKeyRecordV2).pubkeyHex
          : null;
    if (!pubkey || pubkey !== options.expectedExistingPubkey.toLowerCase()) {
      throw new Error("local_key_storage_changed");
    }
  }
  driver.removeItem(LOCAL_NOSTR_KEY_STORAGE_KEY);
}