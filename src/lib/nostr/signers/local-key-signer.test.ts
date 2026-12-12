import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { bytesToHex } from "nostr-tools/utils";
import { exportPersistedNsec, readLocalNostrKeySecret } from "../local-key-storage";
import { LocalKeyNostrSigner } from "./local-key-signer";
import { LOCAL_NOSTR_KEY_STORAGE_KEY, writeLocalNostrKeyRecord } from "../local-key-storage";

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
    const signer = await LocalKeyNostrSigner.createPersisted(secret, {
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
    const signer = await LocalKeyNostrSigner.createPersisted(generateSecretKey(), {
      acknowledgedRisk: true,
      driver,
    });
    const pubkey = await signer.getPublicKey();
    await signer.forgetStoredKey({ expectedExistingPubkey: pubkey });
    expect(driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeUndefined();
  });

  test("invalid import does not overwrite an existing stored key", async () => {
    const driver = createMemoryDriver();
    const good = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, good, true);
    const before = await readLocalNostrKeySecret(driver);

    expect(() =>
      LocalKeyNostrSigner.fromSecretKey(new Uint8Array(32), {
        persist: true,
        acknowledgedRisk: true,
        driver,
      }),
    ).toThrow(/Invalid secp256k1/);

    expect(bytesToHex((await readLocalNostrKeySecret(driver))!)).toBe(bytesToHex(before!));
  });

  test("fromSecretKey does not bind to storage until persistence completes", async () => {
    const driver = createMemoryDriver();
    const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    expect(driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeUndefined();
    await signer.awaitPersistence();
    expect(driver.raw.get(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeTruthy();
  });

  test("persist refuses overwrite without replaceExisting", async () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const signerA = LocalKeyNostrSigner.fromSecretKey(first, {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    await signerA.awaitPersistence();
    const before = await readLocalNostrKeySecret(driver);
    const signerB = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    await expect(signerB.awaitPersistence()).rejects.toThrow(/local_key_already_stored/);
    expect(bytesToHex((await readLocalNostrKeySecret(driver))!)).toBe(bytesToHex(before!));
  });

  test("persist replaces stored key when replaceExisting is true", async () => {
    const driver = createMemoryDriver();
    const first = generateSecretKey();
    const second = generateSecretKey();
    const signerA = LocalKeyNostrSigner.fromSecretKey(first, {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    await signerA.awaitPersistence();
    const signerB = LocalKeyNostrSigner.fromSecretKey(second, {
      persist: true,
      acknowledgedRisk: true,
      driver,
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(first),
    });
    await signerB.awaitPersistence();
    const reloaded = new LocalKeyNostrSigner(driver);
    expect(await reloaded.loadFromStorage()).toBe(true);
    expect(await reloaded.getPublicKey()).toBe(getPublicKey(second));
  });

  test("exportPersistedNsec reads storage not in-memory signer", async () => {
    const driver = createMemoryDriver();
    const inMemory = generateSecretKey();
    const inStorage = generateSecretKey();
    await writeLocalNostrKeyRecord(driver, inStorage, true);
    const signer = LocalKeyNostrSigner.fromSecretKey(inMemory, { driver });
    expect(signer.exportSecretNsec()).not.toBe(await exportPersistedNsec(driver));
    expect(await LocalKeyNostrSigner.exportPersistedNsec(driver)).toBe(
      await exportPersistedNsec(driver),
    );
  });

  test("forgetStoredKey rejects if key changed between opening and confirming forget", async () => {
    const driver = createMemoryDriver();
    const signer = await LocalKeyNostrSigner.createPersisted(generateSecretKey(), {
      acknowledgedRisk: true,
      driver,
    });
    await expect(
      signer.forgetStoredKey({ expectedExistingPubkey: getPublicKey(generateSecretKey()) }),
    ).rejects.toThrow(/local_key_storage_changed/);
    expect(LocalKeyNostrSigner.hasPersistedKey(driver)).toBe(true);
  });

  describe("use-time guard against drifted storage", () => {
    const peer = () => getPublicKey(generateSecretKey());

    async function persistedSigner(driver: ReturnType<typeof createMemoryDriver>) {
      return LocalKeyNostrSigner.createPersisted(generateSecretKey(), {
        acknowledgedRisk: true,
        driver,
      });
    }

    const template = () => ({
      kind: 1,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: "guard",
    });

    test("sign and encrypt work while storage still matches", async () => {
      const driver = createMemoryDriver();
      const signer = await persistedSigner(driver);
      const signed = await signer.signEvent(template());
      expect(signed.pubkey).toBe(await signer.getPublicKey());
      const target = peer();
      const ciphertext = await signer.nip44Encrypt(target, "hi");
      expect(await signer.nip44Decrypt(target, ciphertext)).toBe("hi");
    });

    test("rejects signing and nip44 when another tab replaced the stored key", async () => {
      const driver = createMemoryDriver();
      const signer = await persistedSigner(driver);
      const pubkey = await signer.getPublicKey();
      const target = peer();
      const ciphertext = await signer.nip44Encrypt(target, "hi");
      driver.raw.clear();
      await writeLocalNostrKeyRecord(driver, generateSecretKey(), true);

      await expect(signer.signEvent(template())).rejects.toThrow(/local_key_storage_changed/);
      await expect(signer.nip44Encrypt(target, "hi")).rejects.toThrow(/local_key_storage_changed/);
      await expect(signer.nip44Decrypt(target, ciphertext)).rejects.toThrow(
        /local_key_storage_changed/,
      );
      expect(await signer.getPublicKey()).toBe(pubkey);
    });

    test("rejects signing when another tab forgot the stored key", async () => {
      const driver = createMemoryDriver();
      const signer = await persistedSigner(driver);
      driver.raw.clear();
      await expect(signer.signEvent(template())).rejects.toThrow(/local_key_storage_changed/);
    });

    test("signer loaded from storage is guarded too", async () => {
      const driver = createMemoryDriver();
      await writeLocalNostrKeyRecord(driver, generateSecretKey(), true);
      const signer = new LocalKeyNostrSigner(driver);
      expect(await signer.loadFromStorage()).toBe(true);
      driver.raw.clear();
      await writeLocalNostrKeyRecord(driver, generateSecretKey(), true);
      await expect(signer.signEvent(template())).rejects.toThrow(/local_key_storage_changed/);
    });

    test("non-persisted in-memory signer is not tied to storage", async () => {
      const driver = createMemoryDriver();
      await writeLocalNostrKeyRecord(driver, generateSecretKey(), true);
      const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), { driver });
      await expect(signer.signEvent(template())).resolves.toBeDefined();
    });
  });
});