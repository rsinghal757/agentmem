import { describe, expect, test } from "bun:test";
import { getVaultKeySession, VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { readVaultEncryptionEnabled } from "@/lib/crypto/vault-key-storage";

/** Offline shell shows unlock when encryption enabled and session locked (logic contract). */
describe("offline workspace encryption gate", () => {
  test("requires unlock when local encryption flag set and session locked", () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    ls.setItem("0xmem.vault.encryption-enabled", "1");
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    expect(readVaultEncryptionEnabled(ls)).toBe(true);
    expect(session.isUnlocked()).toBe(false);
    const shouldGate = session.isEncryptionEnabled() && !session.isUnlocked();
    expect(shouldGate).toBe(true);
    resetVaultKeySessionForTests(getVaultKeySession());
  });
});