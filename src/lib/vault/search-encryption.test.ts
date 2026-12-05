import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import { dumpPersistedSearchIndexJson } from "@/lib/crypto/encrypted-vault-search";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { buildSearchDocument } from "@/lib/vault/retrieval/search-document";
import { vaultSearch } from "@/lib/vault/search";
import { VaultLockedError } from "@/lib/crypto/vault-session";

describe("vault search with encryption", () => {
  const userId = "search-enc-user";
  const needle = "unique-token-alpha";
  const body = `---\ntitle: Secret\n---\n${needle}`;

  beforeEach(() => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
  });

  test("persisted IDB search index has no plaintext after encrypted write and lock", async () => {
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
    const storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.prepareEncryptionAtRest(userId);
    await storage.write(userId, "secret.md", body);

    const raw = await inner.read(userId, "secret.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(buildSearchDocument(userId, "secret.md", raw!)).toBeNull();

    const volatileDocs = await storage.getSearchIndex().listForUser(userId);
    expect(volatileDocs.find((d) => d.path === "secret.md")?.corpus).toContain(needle);

    const persistedDump = await dumpPersistedSearchIndexJson(inner, userId);
    expect(persistedDump).not.toContain(needle);
    expect(persistedDump).not.toContain("Secret");

    const hits = await vaultSearch(userId, needle, "fulltext", 5, storage);
    expect(hits.some((h) => h.path === "secret.md")).toBe(true);

    session.lock();
    expect(await dumpPersistedSearchIndexJson(inner, userId)).not.toContain(needle);

    const lockedHits = await vaultSearch(userId, needle, "fulltext", 5, storage);
    expect(lockedHits.some((h) => h.path === "secret.md")).toBe(false);
    await expect(storage.read(userId, "secret.md")).rejects.toBeInstanceOf(VaultLockedError);

    await session.unlock("pw");
    const afterUnlock = await vaultSearch(userId, needle, "fulltext", 5, storage);
    expect(afterUnlock.some((h) => h.path === "secret.md")).toBe(true);
  });
});