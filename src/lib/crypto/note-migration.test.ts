import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  getClientVaultStorage,
  setClientVaultStorage,
} from "@/lib/vault/client/local-storage";
import {
  readRawVaultBlob,
  reencryptAllEnvelopesForNewKey,
} from "./note-migration";
import { isEncryptedNoteEnvelope, peekEnvelopeKeyId } from "./note-envelope";
import { readVaultRotationState } from "./vault-rotation-storage";

describe("note-migration reencrypt", () => {
  const userId = "migrate-user";
  let ls: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  let session: VaultKeySession;
  let inner: IndexedDbVaultStorage;
  let decorator: EncryptedVaultStorage;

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
    decorator = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    setClientVaultStorage(decorator);
  });

  test("reencrypt through getClientVaultStorage does not double-encrypt", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const clientStorage = getClientVaultStorage();
    await clientStorage.write(userId, "note.md", "body-one");

    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });

    await reencryptAllEnvelopesForNewKey({
      storage: clientStorage,
      userId,
      paths: ["note.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);

    const raw = await inner.read(userId, "note.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(peekEnvelopeKeyId(raw!)).toBe(rotation.newKeyId);
    expect(raw!.match(/0xmem:enc:v1:/g)?.length).toBe(1);

    expect(await clientStorage.read(userId, "note.md")).toBe("body-one");
  });

  test("resume skips envelopes already on the new key id", async () => {
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const clientStorage = getClientVaultStorage();
    await clientStorage.write(userId, "a.md", "alpha");
    await clientStorage.write(userId, "b.md", "beta");

    const rotation = await session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });

    const first = await reencryptAllEnvelopesForNewKey({
      storage: clientStorage,
      userId,
      paths: ["a.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    expect(first).toBe(3);

    const second = await reencryptAllEnvelopesForNewKey({
      storage: clientStorage,
      userId,
      paths: ["a.md", "b.md"],
      oldVaultKey: rotation.previousVaultKey,
      oldKeyId: rotation.previousKeyId,
      newSession: rotation.newSession,
    });
    rotation.previousVaultKey.fill(0);
    expect(second).toBe(1);

    const rawA = await readRawVaultBlob(clientStorage, userId, "a.md");
    expect(peekEnvelopeKeyId(rawA!)).toBe(rotation.newKeyId);
    expect(await clientStorage.read(userId, "a.md")).toBe("alpha");
    expect(await clientStorage.read(userId, "b.md")).toBe("beta");
  });
});