import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  reencryptAllEnvelopesForNewKey,
  setAfterMigrateDecryptHookForTests,
} from "./note-migration";
import {
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeKeyId,
} from "./note-envelope";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";
import { resetVaultRotationCancelCoordinatorForTests } from "./vault-rotation-cancel-coordinator";

describe("note migration concurrent edits", () => {
  const userId = "migrate-race";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultRotationCancelCoordinatorForTests();
    setAfterMigrateDecryptHookForTests(null);
  });

  async function rotationFixture() {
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
    await storage.write(userId, "note.md", "original");
    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    return { session, inner, storage, rotation };
  }

  test("save during migration keeps the newer edit", async () => {
    const { inner, storage, rotation } = await rotationFixture();
    setAfterMigrateDecryptHookForTests(async ({ path }) => {
      const newer = await encryptNoteContent({
        vaultKey: rotation.newSession.vaultKey,
        keyId: rotation.newKeyId,
        userId,
        path,
        plaintext: "newer-edit",
      });
      await inner.patchNoteContentAtPath(userId, path, newer);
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
    expect(await storage.read(userId, "note.md")).toBe("newer-edit");
    expect(peekEnvelopeKeyId((await inner.read(userId, "note.md"))!)).toBe(rotation.newKeyId);
  });

  test("delete during migration does not recreate the note", async () => {
    const { inner, storage, rotation } = await rotationFixture();
    setAfterMigrateDecryptHookForTests(async () => {
      await inner.delete(userId, "note.md");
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
    expect(await inner.exists(userId, "note.md")).toBe(false);
    expect(await inner.read(userId, "note.md")).toBeNull();
  });

  test("rename during migration leaves the moved note readable", async () => {
    const { inner, storage, rotation } = await rotationFixture();
    setAfterMigrateDecryptHookForTests(async ({ path, revisionId }) => {
      if (revisionId || path !== "note.md") return;
      await inner.moveNote(userId, "note.md", "renamed.md");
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
    expect(await inner.exists(userId, "note.md")).toBe(false);
    expect(await inner.exists(userId, "renamed.md")).toBe(true);
    const renamedRaw = await inner.read(userId, "renamed.md");
    expect(renamedRaw).not.toBeNull();
    expect(isEncryptedNoteEnvelope(renamedRaw!)).toBe(true);
    expect(await storage.read(userId, "note.md")).toBeNull();
  });
});