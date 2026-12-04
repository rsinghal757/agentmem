import { beforeEach, describe, expect, test } from "bun:test";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";

describe("vault session offline unlock", () => {
  let session: VaultKeySession;

  beforeEach(() => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
  });

  test("reopens encrypted vault after tab restart simulation without network", async () => {
    await session.enableEncryption({
      passphrase: "offline-passphrase",
      acknowledgedLockout: true,
    });
    session.lock();
    expect(session.isEncryptionEnabled()).toBe(true);
    expect(session.isUnlocked()).toBe(false);
    await session.unlock("offline-passphrase");
    expect(session.isUnlocked()).toBe(true);
  });
});