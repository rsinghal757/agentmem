import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { buildSearchDocument } from "@/lib/vault/retrieval/search-document";
import { vaultSearch } from "@/lib/vault/search";
import { VaultLockedError } from "@/lib/crypto/vault-session";

describe("vault search with encryption", () => {
  const userId = "search-enc-user";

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

  test("search index never stores ciphertext corpus when unlocked", async () => {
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
    await storage.write(userId, "secret.md", "---\ntitle: Secret\n---\nunique-token-alpha");

    const raw = await inner.read(userId, "secret.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(buildSearchDocument(userId, "secret.md", raw!)).toBeNull();

    const docs = await inner.getSearchIndex().listForUser(userId);
    const indexed = docs.find((d) => d.path === "secret.md");
    expect(indexed?.corpus).toContain("unique-token-alpha");
    expect(indexed?.corpus).not.toContain("0xmem:enc:v1:");

    const hits = await vaultSearch(userId, "unique-token-alpha", "fulltext", 5, storage);
    expect(hits.some((h) => h.path === "secret.md")).toBe(true);

    session.lock();
    const lockedHits = await vaultSearch(userId, "unique-token-alpha", "fulltext", 5, storage);
    expect(lockedHits.some((h) => h.path === "secret.md")).toBe(false);
    await expect(storage.read(userId, "secret.md")).rejects.toBeInstanceOf(VaultLockedError);
  });
});