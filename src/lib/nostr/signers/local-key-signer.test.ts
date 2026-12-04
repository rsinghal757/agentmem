import { describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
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
    await signer.forgetStoredKey();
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
});