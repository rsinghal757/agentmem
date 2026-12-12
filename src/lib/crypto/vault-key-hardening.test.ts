import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { base64ToBytes } from "./base64";
import {
  PBKDF2_ITERATIONS,
  PBKDF2_ITERATIONS_MIN_FLOOR,
  setPbkdf2IterationsOverrideForTests,
} from "./constants";
import {
  generateVaultKeyMaterial,
  unwrapVaultKey,
  wrapVaultKey,
  wrappedVaultKeyNeedsUpgrade,
  type WrappedVaultKeyRecordV1,
} from "./vault-key";
import {
  aesGcmEncrypt,
  deriveAesKeyFromPassphrase,
  newAesGcmIv,
  newPbkdf2Salt,
} from "./web-crypto";
import { bytesToBase64 } from "./base64";
import {
  WRAPPED_VAULT_KEY_STORAGE_KEY,
  VAULT_ENCRYPTION_ENABLED_KEY,
} from "./constants";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import {
  readPendingWrappedVaultKey,
  VAULT_KEY_ROTATION_STATE_KEY,
  WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY,
} from "./vault-rotation-storage";

async function wrapVaultKeyLegacyV1ForTests(
  vaultKey: Uint8Array,
  passphrase: string,
  meta: { vaultId: string; keyId: string; acknowledgedLockout: boolean },
): Promise<WrappedVaultKeyRecordV1> {
  const iterations = 310_000;
  const salt = newPbkdf2Salt();
  const wrappingKey = await deriveAesKeyFromPassphrase(passphrase, salt, iterations);
  const iv = newAesGcmIv();
  const ciphertext = await aesGcmEncrypt(wrappingKey, iv, vaultKey);
  return {
    version: 1,
    vaultId: meta.vaultId,
    keyId: meta.keyId,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      saltB64: bytesToBase64(salt),
    },
    wrap: {
      ivB64: bytesToBase64(iv),
      ciphertextB64: bytesToBase64(ciphertext),
    },
    createdAt: new Date().toISOString(),
    acknowledgedLockout: true,
  };
}

describe("vault key hardening", () => {
  const meta = {
    vaultId: "vault-hard",
    keyId: "kid-hard",
    acknowledgedLockout: true,
  };

  beforeEach(() => {
    setPbkdf2IterationsOverrideForTests(2_000);
  });

  afterEach(() => {
    setPbkdf2IterationsOverrideForTests(null);
  });

  test("default wrap iteration target is >= 600_000 when override cleared", async () => {
    setPbkdf2IterationsOverrideForTests(null);
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "pass", meta);
    expect(record.kdf.iterations).toBeGreaterThanOrEqual(600_000);
    setPbkdf2IterationsOverrideForTests(2_000);
  });

  test("rejects weak KDF iteration counts on unwrap", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "pass", meta);
    record.kdf.iterations = 1;
    await expect(unwrapVaultKey(record, "pass")).rejects.toThrow(/vault_kdf_iterations_too_weak/);
  });

  test("v1 wrap unwraps without AAD; v2 rejects swapped vaultId", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const legacy = await wrapVaultKeyLegacyV1ForTests(vaultKey, "pass", meta);
    const restored = await unwrapVaultKey(legacy, "pass");
    expect(Array.from(restored)).toEqual(Array.from(vaultKey));

    const v2 = await wrapVaultKey(vaultKey, "pass", meta);
    v2.vaultId = "other-vault";
    await expect(unwrapVaultKey(v2, "pass")).rejects.toThrow(/vault_passphrase_incorrect/);
  });

  test("tampered v2 wrap ciphertext fails AEAD", async () => {
    const { vaultKey } = generateVaultKeyMaterial();
    const record = await wrapVaultKey(vaultKey, "pass", meta);
    const bytes = base64ToBytes(record.wrap.ciphertextB64);
    bytes[0]! ^= 0xff;
    record.wrap.ciphertextB64 = Buffer.from(bytes).toString("base64");
    await expect(unwrapVaultKey(record, "pass")).rejects.toThrow(/vault_passphrase_incorrect/);
  });

  test("unlock upgrades legacy 310k v1 wrap to current iteration v2 wrap", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const { vaultKey } = generateVaultKeyMaterial();
    const legacy = await wrapVaultKeyLegacyV1ForTests(vaultKey, "pw", meta);
    expect(wrappedVaultKeyNeedsUpgrade(legacy)).toBe(true);
    ls.setItem(WRAPPED_VAULT_KEY_STORAGE_KEY, JSON.stringify(legacy));
    ls.setItem(VAULT_ENCRYPTION_ENABLED_KEY, "1");
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.unlock("pw");
    const upgraded = session.getWrappedRecord();
    expect(upgraded?.version).toBe(2);
    expect(wrappedVaultKeyNeedsUpgrade(upgraded!)).toBe(false);
  });

  test("unlock during pending rotation upgrades active wrap using active key-ring entry", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const activeMaterial = generateVaultKeyMaterial();
    const activeKeyId = "kid-active";
    const legacyActive = await wrapVaultKeyLegacyV1ForTests(activeMaterial.vaultKey, "pw", {
      vaultId: "vault-shared",
      keyId: activeKeyId,
      acknowledgedLockout: true,
    });
    const pendingMaterial = generateVaultKeyMaterial();
    pendingMaterial.vaultId = "vault-shared";
    const pendingWrap = await wrapVaultKey(pendingMaterial.vaultKey, "pw", {
      vaultId: "vault-shared",
      keyId: pendingMaterial.keyId,
      acknowledgedLockout: true,
    });
    ls.setItem(WRAPPED_VAULT_KEY_STORAGE_KEY, JSON.stringify(legacyActive));
    ls.setItem(WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY, JSON.stringify(pendingWrap));
    ls.setItem(
      VAULT_KEY_ROTATION_STATE_KEY,
      JSON.stringify({
        version: 1,
        previousKeyId: activeKeyId,
        newKeyId: pendingMaterial.keyId,
        startedAt: new Date().toISOString(),
      }),
    );
    ls.setItem(VAULT_ENCRYPTION_ENABLED_KEY, "1");
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.unlock("pw");
    const activeWrap = session.getWrappedRecord();
    expect(activeWrap?.keyId).toBe(activeKeyId);
    expect(activeWrap?.version).toBe(2);
    const unwrappedActive = await unwrapVaultKey(activeWrap!, "pw");
    expect(Array.from(unwrappedActive)).toEqual(Array.from(activeMaterial.vaultKey));
    const pendingRecord = readPendingWrappedVaultKey(ls);
    const unwrappedPending = await unwrapVaultKey(pendingRecord!, "pw");
    expect(Array.from(unwrappedPending)).toEqual(Array.from(pendingMaterial.vaultKey));
  });
});