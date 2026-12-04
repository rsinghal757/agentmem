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
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import {
  readPendingWrappedVaultKey,
  readVaultRotationState,
} from "./vault-rotation-storage";
import { readWrappedVaultKey } from "./vault-key-storage";

const userId = "invariant-user";

type Fixture = {
  ls: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  session: VaultKeySession;
  inner: IndexedDbVaultStorage;
  storage: EncryptedVaultStorage;
  expected: Map<string, string>;
};

function makeFixture(): Fixture {
  const driver = new Map<string, string>();
  const ls = {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
  const session = new VaultKeySession(ls);
  const inner = createTestIndexedDbVaultStorage(indexedDB);
  const storage = new EncryptedVaultStorage(inner, {
    encryptionEnabled: () => session.isEncryptionEnabled(),
    getUnlockedSession: () => session.getUnlocked(),
  });
  return { ls, session, inner, storage, expected: new Map() };
}

async function assertInvariants(f: Fixture): Promise<void> {
  const client = getClientVaultStorage();
  for (const [path, plaintext] of f.expected) {
    expect(await client.read(userId, path)).toBe(plaintext);
  }
  const paths = await f.inner.list(userId, "", true);
  for (const path of paths) {
    const raw = await f.inner.read(userId, path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) continue;
    const nested = raw.match(/0xmem:enc:v1:/g);
    expect(nested?.length).toBe(1);
    const read = await client.read(userId, path);
    expect(read == null || !isEncryptedNoteEnvelope(read)).toBe(true);
  }
  if (f.session.isEncryptionEnabled()) {
    const revisions = await f.inner.listAllRevisionsForUser(userId);
    for (const revision of revisions) {
      if (!revision.markdown) continue;
      expect(isEncryptedNoteEnvelope(revision.markdown)).toBe(true);
      expect(revision.markdown.match(/0xmem:enc:v1:/g)?.length).toBe(1);
    }
  }
  if (readWrappedVaultKey(f.ls)) {
    expect(f.session.hasWrappedKey()).toBe(true);
  }
}

describe("vault key lifecycle invariants", () => {
  let f: Fixture;

  beforeEach(async () => {
    f = makeFixture();
    await f.inner.clear();
    resetVaultKeySessionForTests(f.session);
    setClientVaultStorage(f.storage);
  });

  test("enable → write → lock → unlock preserves decryptability", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    f.expected.set("a.md", "alpha");
    await f.storage.write(userId, "a.md", "alpha");
    f.session.lock();
    await f.session.unlock("pw");
    await assertInvariants(f);
  });

  test("revision bodies are ciphertext when encryption is enabled", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    f.expected.set("rev.md", "second");
    await f.storage.write(userId, "rev.md", "first");
    await f.storage.write(userId, "rev.md", "second");
    await assertInvariants(f);
  });

  test("rotate → partial migrate → resume → complete", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    f.expected.set("n.md", "note-body");
    await f.storage.write(userId, "n.md", "note-body");

    const rot = await f.session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await reencryptAllEnvelopesForNewKey({
      storage: f.storage,
      userId,
      paths: ["n.md"],
      oldVaultKey: rot.previousVaultKey,
      oldKeyId: rot.previousKeyId,
      newSession: rot.newSession,
    });
    rot.previousVaultKey.fill(0);

    f.session.lock();
    const resumed = new VaultKeySession(f.ls);
    resetVaultKeySessionForTests(resumed);
    await resumed.unlock("pw", { rotationPassphrase: "pw2" });
    setClientVaultStorage(
      new EncryptedVaultStorage(f.inner, {
        encryptionEnabled: () => resumed.isEncryptionEnabled(),
        getUnlockedSession: () => resumed.getUnlocked(),
      }),
    );

    await resumed.completeVaultKeyRotation("pw2");
    resumed.lock();
    await resumed.unlock("pw2");
    f.session = resumed;
    await assertInvariants(f);
    expect(readPendingWrappedVaultKey(f.ls)).toBeNull();
    expect(readVaultRotationState(f.ls)).toBeNull();
  });

  test("rotate → migrate → cancel → active passphrase still decrypts", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    f.expected.set("c.md", "cancel-me");
    await f.storage.write(userId, "c.md", "cancel-me");
    const rot = await f.session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await reencryptAllEnvelopesForNewKey({
      storage: f.storage,
      userId,
      paths: ["c.md"],
      oldVaultKey: rot.previousVaultKey,
      oldKeyId: rot.previousKeyId,
      newSession: rot.newSession,
    });
    rot.previousVaultKey.fill(0);
    await f.session.cancelVaultKeyRotation({
      userId,
      storage: f.storage,
      activePassphrase: "pw",
      rotationPassphrase: "pw2",
    });
    await assertInvariants(f);
    f.session.lock();
    await f.session.unlock("pw");
    await assertInvariants(f);
  });

  test("second rotation while pending is rejected (no wrap loss)", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await f.session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    const pendingBefore = readPendingWrappedVaultKey(f.ls);
    await expect(
      f.session.rotateVaultKey({
        currentPassphrase: "pw2",
        newPassphrase: "pw3",
        acknowledgedLockout: true,
      }),
    ).rejects.toThrow(/vault_rotation_already_pending/);
    expect(readPendingWrappedVaultKey(f.ls)?.keyId).toBe(pendingBefore?.keyId);
  });

  test("passphrase change blocked during pending rotation", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await f.session.rotateVaultKey({
      currentPassphrase: "pw",
      newPassphrase: "pw2",
      acknowledgedLockout: true,
    });
    await expect(
      f.session.changePassphrase({
        currentPassphrase: "pw",
        newPassphrase: "pw-new",
        acknowledgedLockout: true,
      }),
    ).rejects.toThrow(/vault_rotation_in_progress/);
  });

  test("disable encryption locks session without deleting wrap", async () => {
    await f.session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    f.expected.set("d.md", "data");
    await f.storage.write(userId, "d.md", "data");
    f.session.disableEncryptionPreference();
    expect(f.session.isUnlocked()).toBe(false);
    expect(readWrappedVaultKey(f.ls)).not.toBeNull();
    await f.session.unlock("pw");
    await assertInvariants(f);
  });
});