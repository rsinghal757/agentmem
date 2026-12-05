import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { readVaultRotationState } from "./vault-rotation-storage";
import { peekEnvelopeKeyId } from "./note-envelope";
import { readWrappedVaultKey } from "./vault-key-storage";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";
import { resetVaultRotationCancelCoordinatorForTests } from "./vault-rotation-cancel-coordinator";
import { setBeforeRevertRoundHookForTests } from "./note-migration";

describe("vault session rotation guards", () => {
  const userId = "guard-user";
  let ls: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  let session: VaultKeySession;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    resetVaultKeyMutationLockForTests();
    resetVaultRotationCancelCoordinatorForTests();
    setBeforeRevertRoundHookForTests(null);
    const driver = new Map<string, string>();
    ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
  });

  test("rejects second rotation while one is pending", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await expect(
      session.rotateVaultKey({
        currentPassphrase: "pw2",
        newPassphrase: "pw3",
        acknowledgedLockout: true,
      }),
    ).rejects.toThrow(/vault_rotation_already_pending/);
  });

  test("cancel rotation reverts migrated notes and restores active write key", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const activeKeyId = readWrappedVaultKey(ls)!.keyId;
    await storage.write(userId, "note.md", "keep-readable");

    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });

    await reencryptAllEnvelopesForNewKey({
      storage,
      userId,
      paths: ["note.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);

    const inner = storage.getUnderlyingStorage() as IndexedDbVaultStorage;
    expect(peekEnvelopeKeyId((await inner.read(userId, "note.md"))!)).toBe(
      rotation.newKeyId,
    );

    await session.cancelVaultKeyRotation({
      userId,
      storage,
      activePassphrase: "pw",
      rotationPassphrase: "pw2",
    });

    expect(session.hasPendingKeyRotation()).toBe(false);
    expect(session.requireUnlocked().keyId).toBe(activeKeyId);
    expect(await storage.read(userId, "note.md")).toBe("keep-readable");
    expect(peekEnvelopeKeyId((await inner.read(userId, "note.md"))!)).toBe(activeKeyId);

    session.lock();
    await session.unlock("pw");
    expect(await storage.read(userId, "note.md")).toBe("keep-readable");
  });
});