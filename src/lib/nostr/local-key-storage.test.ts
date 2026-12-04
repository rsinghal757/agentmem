import { describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import {
  clearLocalNostrKeyRecord,
  readLocalNostrKeyRecord,
  writeLocalNostrKeyRecord,
  parseImportedNsec,
  LOCAL_NOSTR_KEY_STORAGE_KEY,
} from "./local-key-storage";
import { encodeSecretForExport } from "./local-key-storage";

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
});