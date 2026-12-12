import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  countUnencryptedAtRest,
  encryptExistingPlaintextAtRest,
  readRawVaultBlob,
  setBeforePlaintextHeadSealCasHookForTests,
} from "./note-migration";
import {
  decryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "./note-envelope";

describe("encrypt existing plaintext at rest", () => {
  const userId = "plain-at-rest";

  beforeEach(() => {
    setBeforePlaintextHeadSealCasHookForTests(null);
  });

  function lsDriver() {
    const driver = new Map<string, string>();
    return {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
  }

  test("IndexedDB: seals plaintext heads and revision history", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
  const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    await inner.write(userId, "legacy.md", "head-plain");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await storage.write(userId, "new.md", "already-encrypted");

    const before = await countUnencryptedAtRest(storage, userId);
    expect(before.heads).toBeGreaterThanOrEqual(1);

    const unlocked = session.requireUnlocked();
    const result = await encryptExistingPlaintextAtRest({
      storage,
      userId,
      session: unlocked,
    });
    expect(result.errors).toBe(0);
    expect(result.encrypted).toBeGreaterThan(0);

    const rawLegacy = await readRawVaultBlob(storage, userId, "legacy.md");
    expect(isEncryptedNoteEnvelope(rawLegacy!)).toBe(true);
    expect(peekEnvelopeCipherVersion(rawLegacy!)).toBe(2);

    const revisions = await inner.listAllRevisionsForUser(userId);
    for (const revision of revisions) {
      if (!revision.markdown) continue;
      expect(isEncryptedNoteEnvelope(revision.markdown)).toBe(true);
    }
    expect((await countUnencryptedAtRest(storage, userId)).total).toBe(0);
  });

  test("resume skips encrypted blobs idempotently", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    await inner.write(userId, "a.md", "plain-a");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const unlocked = session.requireUnlocked();
    const first = await encryptExistingPlaintextAtRest({ storage, userId, session: unlocked });
    const second = await encryptExistingPlaintextAtRest({ storage, userId, session: unlocked });
    expect(first.encrypted).toBeGreaterThan(0);
    expect(second.encrypted).toBe(0);
    expect((await countUnencryptedAtRest(storage, userId)).total).toBe(0);
  });

  test("CAS guard avoids clobbering concurrent head edits", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    await inner.write(userId, "race.md", "original");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const unlocked = session.requireUnlocked();

    setBeforePlaintextHeadSealCasHookForTests(async () => {
      await inner.patchNoteContentAtPath(userId, "race.md", "edited-while-sealing");
    });

    await encryptExistingPlaintextAtRest({ storage, userId, session: unlocked });
    expect(await storage.read(userId, "race.md")).toBe("edited-while-sealing");
  });

  test("in-memory hosted storage: seals and purges plaintext revisions", async () => {
    const memory = new InMemoryVaultStorage();
    const user = "hosted-user";
    await memory.write(user, "n.md", "plain");
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(memory, buildVaultCryptoAccess(session));
    const unlocked = session.requireUnlocked();
    await encryptExistingPlaintextAtRest({ storage, userId: user, session: unlocked });
    const head = await memory.getNoteHead(user, "n.md");
    await memory.patchRevisionMarkdown(user, head!.currentRevisionId!, "plain-rev");
    const purged = await memory.purgePlaintextRevisionsForUser(user);
    expect(purged).toBe(0);
    expect(await memory.getRevision(user, head!.currentRevisionId!)).not.toBeNull();
    const raw = await memory.read(user, "n.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId: user,
        path: "n.md",
        envelope: raw!,
        noteId: (await memory.getNoteHead(user, "n.md"))!.noteId,
        revisionId: (await memory.getNoteHead(user, "n.md"))!.currentRevisionId ?? "",
      }),
    ).toContain("plain");
  });
});