/**
 * Wave 2 / P1-4 regression: encryption consistency across hosted writes,
 * wrapped-key import, and fresh-device recovery.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  encryptHostedVaultBody,
  writeHostedEncryptedNote,
} from "@/lib/crypto/hosted-vault-transport";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "@/lib/crypto/note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  exportWrappedVaultKeyJson,
  importWrappedVaultKeyJson,
  readWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";

function memoryDriver() {
  const store = new Map<string, string>();
  return {
    store,
    driver: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
}

describe("Wave 2 / P1-4 encryption consistency", () => {
  beforeEach(() => {
    setPbkdf2IterationsOverrideForTests(1_000);
    resetVaultKeySessionForTests(null);
  });

  test("hosted encrypt helper emits v2 when note/revision ids are known", async () => {
    const { driver } = memoryDriver();
    const session = new VaultKeySession(driver);
    await session.enableEncryption({ passphrase: "hosted-passphrase", acknowledgedLockout: true });
    const unlocked = session.requireUnlocked();

    const envelope = await encryptHostedVaultBody({
      session: unlocked,
      userId: "user-hosted",
      path: "notes/secret.md",
      plaintext: "# Secret\n\nclassified body",
      noteId: "note-uuid",
      revisionId: "rev-uuid",
    });

    expect(isEncryptedNoteEnvelope(envelope)).toBe(true);
    expect(envelope.includes("classified")).toBe(false);
    expect(peekEnvelopeCipherVersion(envelope)).toBe(2);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId: "user-hosted",
        path: "notes/secret.md",
        envelope,
        noteId: "note-uuid",
        revisionId: "rev-uuid",
      }),
    ).toBe("# Secret\n\nclassified body");
  });

  test("writeHostedEncryptedNote persists a v2 head (not a leftover v1 write)", async () => {
    const { driver } = memoryDriver();
    const session = new VaultKeySession(driver);
    await session.enableEncryption({ passphrase: "hosted-passphrase", acknowledgedLockout: true });
    const unlocked = session.requireUnlocked();
    const hosted = new InMemoryVaultStorage();
    const userId = "user-hosted-write";

    await writeHostedEncryptedNote({
      storage: hosted as RevisionCapableVaultStorage,
      session: unlocked,
      userId,
      path: "journal/day.md",
      plaintext: "---\ntitle: Day\n---\nprivate entry",
    });

    const raw = await hosted.read(userId, "journal/day.md");
    expect(raw).not.toBeNull();
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
    expect(raw!.includes("private entry")).toBe(false);

    const head = await hosted.getNoteHead(userId, "journal/day.md");
    expect(head?.currentRevisionId).toBeTruthy();
    const revision = await hosted.getRevision(userId, head!.currentRevisionId!);
    expect(peekEnvelopeCipherVersion(revision!.markdown)).toBe(2);
    expect(revision!.markdown).toBe(raw!);

    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "journal/day.md",
        envelope: raw!,
        noteId: head!.noteId,
        revisionId: head!.currentRevisionId!,
      }),
    ).toContain("private entry");
  });

  test("commitMergeRevision seals the resulting head as v2", async () => {
    const { driver } = memoryDriver();
    const session = new VaultKeySession(driver);
    resetVaultKeySessionForTests(session);
    const inner = new InMemoryVaultStorage();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const userId = "merge-v2-user";
    await session.enableEncryption({ passphrase: "merge-pass", acknowledgedLockout: true });

    await storage.write(userId, "merge.md", "base");
    const head = await storage.getNoteHead(userId, "merge.md");
    expect(head?.currentRevisionId).toBeTruthy();

    await storage.commitMergeRevision(userId, {
      noteId: head!.noteId,
      path: "merge.md",
      parentRevisionIds: [head!.currentRevisionId!],
      noteContent: "merged body",
      revisionMarkdown: "merged body",
      meta: { conflictResolution: "manual_merge" },
    });

    const raw = await inner.read(userId, "merge.md");
    expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
    expect(await storage.read(userId, "merge.md")).toBe("merged body");
  });

  test("wrapped-key import installs wrap for the active account and unlocks", async () => {
    const deviceA = memoryDriver();
    const sessionA = new VaultKeySession(deviceA.driver);
    await sessionA.enableEncryption({
      passphrase: "recovery-passphrase",
      acknowledgedLockout: true,
    });
    const exported = exportWrappedVaultKeyJson(deviceA.driver);
    expect(exported).toBeTruthy();
    const vaultId = sessionA.requireUnlocked().vaultId;
    const keyId = sessionA.requireUnlocked().keyId;

    const deviceB = memoryDriver();
    const sessionB = new VaultKeySession(deviceB.driver);
    expect(sessionB.hasWrappedKey()).toBe(false);

    await sessionB.importWrappedKey({
      wrappedKeyJson: exported!,
      passphrase: "recovery-passphrase",
    });

    expect(sessionB.hasWrappedKey()).toBe(true);
    expect(sessionB.isEncryptionEnabled()).toBe(true);
    expect(sessionB.isUnlocked()).toBe(true);
    expect(sessionB.requireUnlocked().vaultId).toBe(vaultId);
    expect(sessionB.requireUnlocked().keyId).toBe(keyId);
    expect(readWrappedVaultKey(deviceB.driver)?.keyId).toBe(keyId);

    expect(() => importWrappedVaultKeyJson(deviceB.driver, "{not-json")).toThrow(
      /vault_wrap_invalid/,
    );
  });

  test("wrapped-key import rejects wrong passphrase without persisting", async () => {
    const deviceA = memoryDriver();
    const sessionA = new VaultKeySession(deviceA.driver);
    await sessionA.enableEncryption({
      passphrase: "correct-passphrase",
      acknowledgedLockout: true,
    });
    const exported = exportWrappedVaultKeyJson(deviceA.driver)!;

    const deviceB = memoryDriver();
    const sessionB = new VaultKeySession(deviceB.driver);
    await expect(
      sessionB.importWrappedKey({
        wrappedKeyJson: exported,
        passphrase: "wrong-passphrase",
      }),
    ).rejects.toThrow(/vault_passphrase_incorrect/);
    expect(sessionB.hasWrappedKey()).toBe(false);
    expect(deviceB.store.size).toBe(0);
  });

  test("fresh-device recovery: clean storage → import wrap → decrypt existing v2 notes", async () => {
    const userId = "fresh-device-user";
    const plaintext = "# Hello\n\nfrom device A";

    // Device A creates vault + v2 ciphertext (as would exist on hosted/relay storage).
    const deviceA = memoryDriver();
    const sessionA = new VaultKeySession(deviceA.driver);
    resetVaultKeySessionForTests(sessionA);
    const storageA = new EncryptedVaultStorage(
      new InMemoryVaultStorage(),
      buildVaultCryptoAccess(sessionA),
    );
    await sessionA.enableEncryption({
      passphrase: "device-recovery-pass",
      acknowledgedLockout: true,
    });
    await storageA.write(userId, "inbox/hello.md", plaintext);
    const headA = await storageA.getNoteHead(userId, "inbox/hello.md");
    const noteId = headA!.noteId;
    const revisionId = headA!.currentRevisionId!;
    const unlockedA = sessionA.requireUnlocked();
    const keyIdA = unlockedA.keyId;
    const vaultKeyCopy = new Uint8Array(unlockedA.vaultKey);
    const wrapJson = exportWrappedVaultKeyJson(deviceA.driver)!;

    // Hosted/relay store holds only the v2 ciphertext + note metadata.
    const remote = new InMemoryVaultStorage();
    await remote.write(userId, "inbox/hello.md", "bootstrap");
    const remoteHead = await remote.getNoteHead(userId, "inbox/hello.md");
    const remoteNoteId = remoteHead!.noteId;
    const remoteRevisionId = remoteHead!.currentRevisionId!;
    const remoteV2 = await encryptNoteContent({
      vaultKey: vaultKeyCopy,
      keyId: keyIdA,
      userId,
      path: "inbox/hello.md",
      plaintext,
      noteId: remoteNoteId,
      revisionId: remoteRevisionId,
    });
    expect(peekEnvelopeCipherVersion(remoteV2)).toBe(2);
    expect(
      await remote.compareAndSetNoteContent(userId, "inbox/hello.md", "bootstrap", remoteV2),
    ).toBe("written");
    expect(
      await remote.compareAndSetRevisionMarkdown(
        userId,
        remoteRevisionId,
        "bootstrap",
        remoteV2,
      ),
    ).toBe("written");
    vaultKeyCopy.fill(0);
    sessionA.lock();
    expect(noteId).toBeTruthy();
    expect(revisionId).toBeTruthy();

    // Fresh device B: empty local key material + remote ciphertext only.
    const deviceB = memoryDriver();
    const sessionB = new VaultKeySession(deviceB.driver);
    resetVaultKeySessionForTests(sessionB);
    expect(sessionB.hasWrappedKey()).toBe(false);

    const storageBLocked = new EncryptedVaultStorage(remote, buildVaultCryptoAccess(sessionB));
    await expect(storageBLocked.read(userId, "inbox/hello.md")).rejects.toThrow();

    await sessionB.importWrappedKey({
      wrappedKeyJson: wrapJson,
      passphrase: "device-recovery-pass",
    });

    expect(sessionB.isUnlocked()).toBe(true);
    expect(sessionB.requireUnlocked().keyId).toBe(keyIdA);
    expect(peekEnvelopeCipherVersion((await remote.read(userId, "inbox/hello.md"))!)).toBe(2);

    const storageB = new EncryptedVaultStorage(remote, buildVaultCryptoAccess(sessionB));
    expect(await storageB.read(userId, "inbox/hello.md")).toBe(plaintext);
  });
});
