import { describe, expect, test } from "bun:test";
import {
  resolveOfflineVaultAccessGate,
} from "@/lib/crypto/offline-encryption-binding";
import { getVaultKeySession, VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";

/** Offline shell shows unlock when encryption enabled and session locked (logic contract). */
describe("offline workspace encryption gate", () => {
  test("requires unlock when encryption at rest is active and session locked", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    session.lock();
    const shouldGate = session.isEncryptionEnabled() && !session.isUnlocked();
    expect(shouldGate).toBe(true);
    expect(
      resolveOfflineVaultAccessGate({
        rememberedUserId: "local-guest:offline",
        activeUserId: "local-guest:offline",
        encryptionEnabledOnActiveSession: true,
        vaultUnlocked: false,
        rememberedUserHasEncryptionBinding: true,
      }).status,
    ).toBe("unlock_required");
    expect(
      resolveOfflineVaultAccessGate({
        rememberedUserId: "local-guest:offline",
        activeUserId: null,
        encryptionEnabledOnActiveSession: false,
        vaultUnlocked: false,
        rememberedUserHasEncryptionBinding: true,
      }).status,
    ).toBe("bind_required");
    resetVaultKeySessionForTests(getVaultKeySession());
  });
});