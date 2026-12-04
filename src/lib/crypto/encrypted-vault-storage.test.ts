import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { generateVaultKeyMaterial } from "./vault-key";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { readWrappedVaultKey } from "./vault-key-storage";
import { readVaultRotationState } from "./vault-rotation-storage";

describe("EncryptedVaultStorage", () => {
  const userId = "enc-user";
  let ls: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  let session: VaultKeySession;
  let inner: IndexedDbVaultStorage;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    const driver = new Map<string, string>();
    ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
  });

  test("legacy plaintext readable when encryption enabled but locked", async () => {
    await inner.write(userId, "legacy.md", "plain");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    session.lock();
    expect(await storage.read(userId, "legacy.md")).toBe("plain");
  });

  test("encrypted notes require unlock", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(userId, "secret.md", "classified");
    session.lock();
    await expect(storage.read(userId, "secret.md")).rejects.toThrow(/Unlock vault encryption/i);
    await session.unlock("pw");
    expect(await storage.read(userId, "secret.md")).toBe("classified");
  });

  test("raw IndexedDB stores envelope not plaintext", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(userId, "secret.md", "classified");
    const raw = await inner.read(userId, "secret.md");
    expect(raw?.includes("classified")).toBe(false);
    expect(raw?.startsWith("0xmem:enc:v1:")).toBe(true);
  });

  test("key rotation reencrypts envelopes", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const activeBefore = readWrappedVaultKey(ls)!;
    await storage.write(userId, "note.md", "rotate-me");
    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    const activeMid = readWrappedVaultKey(ls)!;
    expect(activeMid.keyId).toBe(activeBefore.keyId);
    expect(session.hasPendingKeyRotation()).toBe(true);
    const count = await reencryptAllEnvelopesForNewKey({
      storage,
      userId,
      paths: ["note.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);
    expect(count).toBe(2);
    await session.completeVaultKeyRotation("pw2");
    expect(session.hasPendingKeyRotation()).toBe(false);
    expect(readWrappedVaultKey(ls)!.keyId).toBe(rotation.newKeyId);
    await session.lock();
    await session.unlock("pw2");
    expect(await storage.read(userId, "note.md")).toBe("rotate-me");
  });

  test("mid-rotation crash keeps notes readable and can finish rotation", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(userId, "note.md", "still-readable");
    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    rotation.previousVaultKey.fill(0);
    session.lock();

    const resumed = new VaultKeySession(ls);
    resetVaultKeySessionForTests(resumed);
    await resumed.unlock("pw", { rotationPassphrase: "pw2" });
    const resumedStorage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => resumed.isEncryptionEnabled(),
      getUnlockedSession: () => resumed.getUnlocked(),
    });
    expect(await resumedStorage.read(userId, "note.md")).toBe("still-readable");
    expect(resumed.hasPendingKeyRotation()).toBe(true);

    const rotationState = readVaultRotationState(ls)!;
    const unlocked = resumed.requireUnlocked();
    const oldRingEntry = unlocked.decryptKeyRing.find(
      (e) => e.keyId === rotationState.previousKeyId,
    );
    expect(oldRingEntry).toBeDefined();

    const count = await reencryptAllEnvelopesForNewKey({
      storage: resumedStorage,
      userId,
      paths: ["note.md"],
      oldVaultKey: oldRingEntry!.vaultKey,
      oldKeyId: rotationState.previousKeyId,
      newSession: unlocked,
    });
    expect(count).toBe(2);
    await resumed.completeVaultKeyRotation("pw2");
    resumed.lock();
    await resumed.unlock("pw2");
    expect(await resumedStorage.read(userId, "note.md")).toBe("still-readable");
  });
});