import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { importHostedVaultIntoLocal } from "./import-from-hosted";
import type { VaultMarkdownSource } from "./vault-markdown-source";

describe("importHostedVaultIntoLocal with encryption", () => {
  const userId = "import-enc-user";
  let driver: Map<string, string>;
  let session: VaultKeySession;
  let inner: IndexedDbVaultStorage;
  let local: EncryptedVaultStorage;

  beforeEach(async () => {
    driver = new Map();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    local = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
  });

  test("imports decrypted markdown once when vault unlocked (not double envelope)", async () => {
    await session.enableEncryption({ passphrase: "passphrase-long", acknowledgedLockout: true });
    const hosted: VaultMarkdownSource = {
      listMarkdownPaths: async () => ["note.md"],
      readContent: async () => "# Title\n\nPlain hosted body",
    };
    const result = await importHostedVaultIntoLocal(userId, local, hosted);
    expect(result.imported).toBe(1);
    const stored = await inner.read(userId, "note.md");
    expect(stored?.startsWith("0xmem:enc:v1:")).toBe(true);
    const plaintext = await local.read(userId, "note.md");
    expect(plaintext).toBe("# Title\n\nPlain hosted body");
  });

  test("fails clearly when hosted source requires unlock", async () => {
    await session.enableEncryption({ passphrase: "passphrase-long", acknowledgedLockout: true });
    session.lock();
    const hosted: VaultMarkdownSource = {
      listMarkdownPaths: async () => ["note.md"],
      readContent: async () => {
        throw new Error("Unlock vault encryption to export or import hosted notes");
      },
    };
    await expect(importHostedVaultIntoLocal(userId, local, hosted)).rejects.toThrow(
      /Unlock vault encryption/,
    );
  });
});