import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { generateVaultKeyMaterial } from "./vault-key";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";

describe("EncryptedVaultStorage", () => {
  const userId = "enc-user";
  let driver: Map<string, string>;
  let session: VaultKeySession;
  let inner: IndexedDbVaultStorage;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    driver = new Map();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    inner = new IndexedDbVaultStorage(indexedDB);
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
    await storage.write(userId, "note.md", "rotate-me");
    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    const count = await reencryptAllEnvelopesForNewKey({
      storage: inner,
      userId,
      paths: ["note.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);
    expect(count).toBe(1);
    await session.lock();
    await session.unlock("pw2");
    expect(await storage.read(userId, "note.md")).toBe("rotate-me");
  });
});