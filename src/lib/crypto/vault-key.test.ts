import { beforeEach, describe, expect, test } from "bun:test";
import { base64ToBytes } from "./base64";
import {
  generateVaultKeyMaterial,
  parseWrappedVaultKeyRecord,
  unwrapVaultKey,
  wrapVaultKey,
} from "./vault-key";

describe("vault key wrap", () => {
  const meta = {
    vaultId: "vault-1",
    keyId: "kid-1",
    acknowledgedLockout: true,
  };

  test("round-trips vault key with passphrase", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "correct horse battery staple", meta);
    const restored = await unwrapVaultKey(record, "correct horse battery staple");
    expect(Array.from(restored)).toEqual(Array.from(vaultKey));
  });

  test("wrong passphrase fails without mutating record", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "secret-a", meta);
    const before = JSON.stringify(record);
    await expect(unwrapVaultKey(record, "secret-b")).rejects.toThrow(/vault_passphrase_incorrect/);
    expect(JSON.stringify(record)).toBe(before);
  });

  test("tampered wrap ciphertext fails AEAD", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "secret-a", meta);
    const bytes = base64ToBytes(record.wrap.ciphertextB64);
    bytes[0]! ^= 0xff;
    record.wrap.ciphertextB64 = Buffer.from(bytes).toString("base64");
    await expect(unwrapVaultKey(record, "secret-a")).rejects.toThrow(/vault_passphrase_incorrect/);
  });

  test("requires lockout acknowledgement", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    await expect(
      wrapVaultKey(vaultKey, "pw", { ...meta, acknowledgedLockout: false }),
    ).rejects.toThrow(/lockout_acknowledgement_required/);
  });

  test("parseWrappedVaultKeyRecord rejects malformed JSON", () => {
    expect(parseWrappedVaultKeyRecord("{")).toBeNull();
    expect(parseWrappedVaultKeyRecord(JSON.stringify({ version: 2 }))).toBeNull();
  });
});