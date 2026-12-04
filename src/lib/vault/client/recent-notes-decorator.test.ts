import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { listRecentVaultNotes } from "./recent-notes";

const USER = "recent-decorator-user";

describe("listRecentVaultNotes with EncryptedVaultStorage", () => {
  let inner: IndexedDbVaultStorage;
  let storage: EncryptedVaultStorage;
  let session: VaultKeySession;

  beforeEach(async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    inner = new IndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
  });

  test("edited older note sorts first using IndexedDB updatedAt through decorator", async () => {
    const oldDate = "2020-01-01T00:00:00.000Z";
    const newDate = "2026-06-01T00:00:00.000Z";
    await storage.write(
      USER,
      "older.md",
      `---\ntitle: Older\nupdated: ${oldDate}\n---\n\n# Older`,
    );
    await storage.write(
      USER,
      "newer.md",
      `---\ntitle: Newer\nupdated: ${newDate}\n---\n\n# Newer`,
    );
    await new Promise((r) => setTimeout(r, 5));
    await storage.write(
      USER,
      "older.md",
      `---\ntitle: Older\nupdated: ${oldDate}\n---\n\n# Older edited`,
    );

    const rows = await storage.listWithUpdatedAt(USER);
    const olderRow = rows.find((r) => r.path === "older.md");
    const newerRow = rows.find((r) => r.path === "newer.md");
    expect(olderRow && newerRow && olderRow.updatedAt > newerRow.updatedAt).toBe(true);

    const recent = await listRecentVaultNotes(USER, storage, 10);
    expect(recent[0]?.path).toBe("older.md");
  });
});