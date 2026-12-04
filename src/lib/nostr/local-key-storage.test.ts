import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { bytesToHex } from "nostr-tools/utils";
import {
  clearLocalNostrKeyRecord,
  exportPersistedNsec,
  readLocalNostrKeyRecord,
  readPersistedPubkeyHex,
  writeLocalNostrKeyRecord,
  parseImportedNsec,
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  encodeSecretForExport,
} from "./local-key-storage";

function createMemoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    raw: map,
  };
}

describe("local Nostr key storage", () => {
  test("refuses write without risk acknowledgement", () => {
    const driver = createMemoryDriver();
    expect(() =>
      writeLocalNostrKeyRecord(driver, generateSecretKey(), false),
    ).toThrow(/Risk acknowledgement/);
  });

  test("round-trips secret in browser storage driver only", () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    writeLocalNostrKeyRecord(driver, secret, true);
    const stored = driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain("http");
    const record = readLocalNostrKeyRecord(driver);
    expect(record?.secretHex).toHaveLength(64);
    clearLocalNostrKeyRecord(driver);
    expect(readLocalNostrKeyRecord(driver)).toBeNull();
  });

  test("parseImportedNsec accepts nsec exports", () => {
    const secret = generateSecretKey();
    const nsec = encodeSecretForExport(secret);
    const roundTrip = parseImportedNsec(nsec);
    expect(roundTrip).toEqual(secret);
  });

  test("refuses overwrite without replaceExisting flag", () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    writeLocalNostrKeyRecord(driver, first, true);
    const before = readLocalNostrKeyRecord(driver)!.secretHex;
    const second = generateSecretKey();
    expect(() => writeLocalNostrKeyRecord(driver, second, true)).toThrow(
      /local_key_already_stored/,
    );
    expect(readLocalNostrKeyRecord(driver)!.secretHex).toBe(before);
  });

  test("allows overwrite with replaceExisting flag", () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const second = generateSecretKey();
    writeLocalNostrKeyRecord(driver, first, true);
    writeLocalNostrKeyRecord(driver, second, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(first),
    });
    expect(readLocalNostrKeyRecord(driver)!.secretHex).toBe(bytesToHex(second));
  });

  test("replace requires expectedExistingPubkey", () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    writeLocalNostrKeyRecord(driver, first, true);
    expect(() =>
      writeLocalNostrKeyRecord(driver, generateSecretKey(), true, { replaceExisting: true }),
    ).toThrow(/expected_existing_pubkey_required/);
  });

  test("replace aborts when stored pubkey changed", () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const second = generateSecretKey();
    writeLocalNostrKeyRecord(driver, first, true);
    expect(() =>
      writeLocalNostrKeyRecord(driver, second, true, {
        replaceExisting: true,
        expectedExistingPubkey: getPublicKey(generateSecretKey()),
      }),
    ).toThrow(/local_key_storage_changed/);
    expect(readLocalNostrKeyRecord(driver)!.secretHex).toBe(bytesToHex(first));
  });

  test("clear with wrong expected pubkey leaves storage intact", () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    writeLocalNostrKeyRecord(driver, secret, true);
    expect(() =>
      clearLocalNostrKeyRecord(driver, {
        expectedExistingPubkey: getPublicKey(generateSecretKey()),
      }),
    ).toThrow(/local_key_storage_changed/);
    expect(readLocalNostrKeyRecord(driver)).not.toBeNull();
  });

  test("readPersistedPubkeyHex matches stored secret", () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    writeLocalNostrKeyRecord(driver, secret, true);
    expect(readPersistedPubkeyHex(driver)).toBe(getPublicKey(secret));
  });

  test("exportPersistedNsec returns nsec for stored key", () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    writeLocalNostrKeyRecord(driver, secret, true);
    expect(exportPersistedNsec(driver)).toBe(encodeSecretForExport(secret));
  });
});