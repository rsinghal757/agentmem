import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { isEncryptedNoteEnvelope, peekEnvelopeKeyId } from "./note-envelope";
import { readWrappedVaultKey } from "./vault-key-storage";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";
import {
  isVaultRotationCancelInProgress,
  resetVaultRotationCancelCoordinatorForTests,
} from "./vault-rotation-cancel-coordinator";
import { setBeforeRevertRoundHookForTests } from "./note-migration";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";

describe("encrypted inbound sync vs rotation cancel", () => {
  const userId = "inbound-rotation";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultRotationCancelCoordinatorForTests();
    setBeforeRevertRoundHookForTests(null);
  });

  test("applySyncedRevision waits for rotation cancel and seals with active key", async () => {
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
    await storage.write(userId, "sync.md", "base");

    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await reencryptAllEnvelopesForNewKey({
      storage,
      userId,
      paths: ["sync.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);

    const head = await storage.getNoteHead(userId, "sync.md");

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

    const remoteUpdate = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "inbound-rev",
      path: "sync.md",
      markdown: "from-relay",
      operation: "update",
      parentRevisionIds: [head!.currentRevisionId!],
      timestamp: Date.now(),
    });

    let applyFinished = false;
    const applyPromise = storage.applySyncedRevision(userId, remoteUpdate).then((outcome) => {
      applyFinished = true;
      return outcome;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(applyFinished).toBe(false);

    releaseRevert();
    const outcome = await Promise.all([cancelPromise, applyPromise]).then(([, o]) => o);
    expect(outcome).toBe("applied");
    expect(applyFinished).toBe(true);

    const sealed = await inner.getRevision(userId, "inbound-rev");
    expect(sealed).not.toBeNull();
    expect(isEncryptedNoteEnvelope(sealed!.markdown)).toBe(true);
    expect(peekEnvelopeKeyId(sealed!.markdown)).toBe(activeKeyId);
    expect(await storage.read(userId, "sync.md")).toBe("from-relay");
  });
});