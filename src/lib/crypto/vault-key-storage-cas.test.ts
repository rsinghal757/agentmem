import { describe, expect, test } from "bun:test";
import {
  commitInitialWrappedVaultKeyIfAbsent,
  readWrappedVaultKey,
  type VaultKeyStorageDriver,
} from "./vault-key-storage";
import { generateVaultKeyMaterial, wrapVaultKey } from "./vault-key";

function driver(): VaultKeyStorageDriver {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe("commitInitialWrappedVaultKeyIfAbsent", () => {
  test("second commit loses to the first", async () => {
    const d = driver();
    const m1 = generateVaultKeyMaterial();
    const r1 = await wrapVaultKey(m1.vaultKey, "pw", {
      vaultId: m1.vaultId,
      keyId: m1.keyId,
      acknowledgedLockout: true,
    });
    const m2 = generateVaultKeyMaterial();
    const r2 = await wrapVaultKey(m2.vaultKey, "pw", {
      vaultId: m2.vaultId,
      keyId: m2.keyId,
      acknowledgedLockout: true,
    });
    expect(commitInitialWrappedVaultKeyIfAbsent(d, r1)).toBe(true);
    expect(commitInitialWrappedVaultKeyIfAbsent(d, r2)).toBe(false);
    expect(readWrappedVaultKey(d)?.keyId).toBe(r1.keyId);
  });
});