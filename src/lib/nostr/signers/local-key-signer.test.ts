import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { exportPersistedNsec } from "../local-key-storage";
import { LocalKeyNostrSigner } from "./local-key-signer";
import {
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  readLocalNostrKeyRecord,
  writeLocalNostrKeyRecord,
} from "../local-key-storage";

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

describe("LocalKeyNostrSigner", () => {
  test("disconnect clears memory but keeps persisted key", async () => {
    const driver = createMemoryDriver();
    const secret = generateSecretKey();
    const signer = LocalKeyNostrSigner.fromSecretKey(secret, {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
  const pubkey = await signer.getPublicKey();
    await signer.disconnect();
    expect(LocalKeyNostrSigner.hasPersistedKey(driver)).toBe(true);
    const reloaded = new LocalKeyNostrSigner(driver);
    expect(await reloaded.loadFromStorage()).toBe(true);
    expect(await reloaded.getPublicKey()).toBe(pubkey);
  });

  test("forgetStoredKey removes persisted material", async () => {
    const driver = createMemoryDriver();
    const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    const pubkey = await signer.getPublicKey();
    await signer.forgetStoredKey({ expectedExistingPubkey: pubkey });
    expect(driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeUndefined();
  });

  test("invalid import does not overwrite an existing stored key", () => {
    const driver = createMemoryDriver();
    const good = generateSecretKey();
    writeLocalNostrKeyRecord(driver, good, true);
    const before = readLocalNostrKeyRecord(driver)?.secretHex;

    expect(() =>
      LocalKeyNostrSigner.fromSecretKey(new Uint8Array(32), {
        persist: true,
        acknowledgedRisk: true,
        driver,
      }),
    ).toThrow(/Invalid secp256k1/);

    expect(readLocalNostrKeyRecord(driver)?.secretHex).toBe(before);
  });

  test("persist refuses overwrite without replaceExisting", () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    LocalKeyNostrSigner.fromSecretKey(first, {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    const before = readLocalNostrKeyRecord(driver)?.secretHex;
    expect(() =>
      LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
        persist: true,
        acknowledgedRisk: true,
        driver,
      }),
    ).toThrow(/local_key_already_stored/);
    expect(readLocalNostrKeyRecord(driver)?.secretHex).toBe(before);
  });

  test("persist replaces stored key when replaceExisting is true", async () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const second = generateSecretKey();
    LocalKeyNostrSigner.fromSecretKey(first, {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    LocalKeyNostrSigner.fromSecretKey(second, {
      persist: true,
      acknowledgedRisk: true,
      driver,
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(first),
    });
    const reloaded = new LocalKeyNostrSigner(driver);
    expect(await reloaded.loadFromStorage()).toBe(true);
    expect(await reloaded.getPublicKey()).toBe(getPublicKey(second));
  });

  test("exportPersistedNsec reads storage not in-memory signer", () => {
    const driver = createMemoryDriver();
    const inMemory = generateSecretKey();
    const inStorage = generateSecretKey();
    writeLocalNostrKeyRecord(driver, inStorage, true);
    const signer = LocalKeyNostrSigner.fromSecretKey(inMemory, { driver });
    expect(signer.exportSecretNsec()).not.toBe(exportPersistedNsec(driver));
    expect(LocalKeyNostrSigner.exportPersistedNsec(driver)).toBe(exportPersistedNsec(driver));
  });

  test("forgetStoredKey rejects if key changed between opening and confirming forget", async () => {
    const driver = createMemoryDriver();
    const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    await expect(
      signer.forgetStoredKey({ expectedExistingPubkey: getPublicKey(generateSecretKey()) }),
    ).rejects.toThrow(/local_key_storage_changed/);
    expect(LocalKeyNostrSigner.hasPersistedKey(driver)).toBe(true);
  });
});