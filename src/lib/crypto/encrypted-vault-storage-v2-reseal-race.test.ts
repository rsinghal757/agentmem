import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
  resetEncryptedVaultRevisionCasHooksForTests,
  setBeforeEncryptedV2ResealHookForTests,
} from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "./note-envelope";

describe("encrypted v2 reseal CAS guard", () => {
  const userId = "v2-reseal-race";

  beforeEach(() => {
    resetEncryptedVaultRevisionCasHooksForTests();
  });

  afterEach(() => {
    resetEncryptedVaultRevisionCasHooksForTests();
  });

  function installLs() {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    return ls;
  }

  test("overlapping writes leave the newer head decryptable without corrupt bindings", async () => {
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const session = new VaultKeySession(installLs());
    resetVaultKeySessionForTests(session);
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });

    const unlocked = session.requireUnlocked();
    setBeforeEncryptedV2ResealHookForTests(async () => {
      const winnerPlaceholder = await encryptNoteContent({
        vaultKey: unlocked.vaultKey,
        keyId: unlocked.keyId,
        userId,
        path: "race.md",
        plaintext: "winner-body",
      });
      await inner.write(userId, "race.md", winnerPlaceholder);
    });

    await storage.write(userId, "race.md", "loser-body");

    expect(await storage.read(userId, "race.md")).toBe("winner-body");
    expect(await storage.read(userId, "race.md")).not.toBe("loser-body");

    const raw = await inner.read(userId, "race.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);

    const head = await inner.getNoteHead(userId, "race.md");
    const revision = await inner.getRevision(userId, head!.currentRevisionId!);
    expect(revision?.markdown ?? "").toBe(raw ?? "");
    const headVersion = peekEnvelopeCipherVersion(raw!);
    expect(revision?.markdown).not.toBeNull();
    expect(headVersion).toBe(peekEnvelopeCipherVersion(revision!.markdown));
  });
});