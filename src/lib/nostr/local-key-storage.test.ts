import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { bytesToHex } from "nostr-tools/utils";
import {
  clearLocalNostrKeyRecord,
  exportPersistedNsec,
  readLocalNostrKeySecret,
  readPersistedPubkeyHex,
  readPersistedPubkeyHexSync,
  storedRecordContainsPlaintextSecretHex,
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
  test("refuses write without risk acknowledgement", async () => {
    const driver = createMemoryDriver();
    await expect(
      writeLocalNostrKeyRecord(driver, generateSecretKey(), false),
    ).rejects.toThrow(/Risk acknowledgement/);
  });

  test("never stores raw secretHex after save", async () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, secret, true);
    const stored = driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(bytesToHex(secret));
    expect(storedRecordContainsPlaintextSecretHex(stored)).toBe(false);
    const loaded = await readLocalNostrKeySecret(driver);
    expect(bytesToHex(loaded!)).toBe(bytesToHex(secret));
    clearLocalNostrKeyRecord(driver);
    expect(await readLocalNostrKeySecret(driver)).toBeNull();
  });

  test("migrates legacy plaintext localStorage and scrubs hex", async () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    driver.setItem(
      LOCAL_NOSTR_KEY_STORAGE_KEY,
      JSON.stringify({
        secretHex: bytesToHex(secret),
        createdAt: new Date().toISOString(),
        acknowledgedRisk: true,
      }),
    );
    const loaded = await readLocalNostrKeySecret(driver);
    expect(bytesToHex(loaded!)).toBe(bytesToHex(secret));
    const stored = driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY)!;
    expect(storedRecordContainsPlaintextSecretHex(stored)).toBe(false);
  });

  test("parseImportedNsec accepts nsec exports", () => {
    const secret = generateSecretKey();
    const nsec = encodeSecretForExport(secret);
    const roundTrip = parseImportedNsec(nsec);
    expect(roundTrip).toEqual(secret);
  });

  test("refuses overwrite without replaceExisting flag", async () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, first, true);
    const before = await readLocalNostrKeySecret(driver);
    const second = generateSecretKey();
    await expect(writeLocalNostrKeyRecord(driver, second, true)).rejects.toThrow(
      /local_key_already_stored/,
    );
    expect(bytesToHex((await readLocalNostrKeySecret(driver))!)).toBe(bytesToHex(before!));
  });

  test("allows overwrite with replaceExisting flag", async () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const second = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, first, true);
    await writeLocalNostrKeyRecord(driver, second, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(first),
    });
    expect(bytesToHex((await readLocalNostrKeySecret(driver))!)).toBe(bytesToHex(second));
  });

  test("readPersistedPubkeyHex matches stored secret", async () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, secret, true);
    expect(readPersistedPubkeyHexSync(driver)).toBe(getPublicKey(secret));
    expect(await readPersistedPubkeyHex(driver)).toBe(getPublicKey(secret));
  });

  test("exportPersistedNsec returns nsec for stored key", async () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, secret, true);
    expect(await exportPersistedNsec(driver)).toBe(encodeSecretForExport(secret));
  });
});