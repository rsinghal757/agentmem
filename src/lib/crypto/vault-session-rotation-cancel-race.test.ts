import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { peekEnvelopeKeyId, isEncryptedNoteEnvelope } from "./note-envelope";
import { readWrappedVaultKey } from "./vault-key-storage";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";
import {
  isVaultRotationCancelInProgress,
  resetVaultRotationCancelCoordinatorForTests,
} from "./vault-rotation-cancel-coordinator";
import { setBeforeRevertRoundHookForTests } from "./note-migration";

describe("rotation cancel vs concurrent save", () => {
  const userId = "rotation-cancel-race";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultRotationCancelCoordinatorForTests();
    setBeforeRevertRoundHookForTests(null);
  });

  test("encrypt writes wait for rotation cancel and use active key afterward", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));

    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const activeKeyId = readWrappedVaultKey(ls)!.keyId;
    await storage.write(userId, "race.md", "readable");

    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await reencryptAllEnvelopesForNewKey({
      storage,
      userId,
      paths: ["race.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);

    let releaseRevert!: () => void;
    const holdRevert = new Promise<void>((resolve) => {
      releaseRevert = resolve;
    });
    setBeforeRevertRoundHookForTests(() => holdRevert);

    const cancelPromise = session.cancelVaultKeyRotation({
      userId,
      storage,
      activePassphrase: "pw",
      rotationPassphrase: "pw2",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isVaultRotationCancelInProgress()).toBe(true);

    let writeFinished = false;
    const writePromise = storage.write(userId, "race.md", "after-cancel").then(() => {
      writeFinished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writeFinished).toBe(false);

    releaseRevert();
    await Promise.all([cancelPromise, writePromise]);
    expect(writeFinished).toBe(true);

    const raw = await inner.read(userId, "race.md");
    expect(raw).not.toBeNull();
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(peekEnvelopeKeyId(raw!)).toBe(activeKeyId);
    expect(await storage.read(userId, "race.md")).toBe("after-cancel");

    session.lock();
    await session.unlock("pw");
    expect(await storage.read(userId, "race.md")).toBe("after-cancel");
  });
});