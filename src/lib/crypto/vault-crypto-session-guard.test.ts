import { describe, expect, test } from "bun:test";
import { encryptNoteContent } from "./note-envelope";
import { generateVaultKeyMaterial } from "./vault-key";
import {
  VaultCryptoEpochGuard,
  assertVaultKeyMaterialUsable,
  cloneUnlockedVaultSession,
} from "./vault-crypto-session-guard";
import { VaultKeySession, VaultLockedError, resetVaultKeySessionForTests } from "./vault-session";
import { buildVaultCryptoAccess } from "./encrypted-vault-storage";

describe("vault crypto session guard", () => {
  test("rejects all-zero vault key material", () => {
    expect(() => assertVaultKeyMaterialUsable(new Uint8Array(32))).toThrow(VaultLockedError);
  });

  test("encryptNoteContent refuses zeroed key buffer", async () => {
    const material = generateVaultKeyMaterial();
    material.vaultKey.fill(0);
    await expect(
      encryptNoteContent({
        vaultKey: material.vaultKey,
        keyId: material.keyId,
        userId: "u",
        path: "n.md",
        plaintext: "x",
      }),
    ).rejects.toThrow(VaultLockedError);
  });

  test("epoch guard aborts when session locks between await points", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const access = buildVaultCryptoAccess(session);
    const guard = new VaultCryptoEpochGuard(access);
    const { epoch, session: snapshot } = guard.begin();
    expect(snapshot.vaultKey).not.toBe(session.getUnlocked()!.vaultKey);
    session.lockFromPeerTab();
    expect(() => guard.assertEpochUnchanged(epoch)).toThrow(VaultLockedError);
  });

  test("cloneUnlockedVaultSession snapshots bytes separately from live session", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const live = session.getUnlocked()!;
    const snapshot = cloneUnlockedVaultSession(live);
    live.vaultKey.fill(0);
    expect(snapshot.vaultKey.some((b) => b !== 0)).toBe(true);
  });
});