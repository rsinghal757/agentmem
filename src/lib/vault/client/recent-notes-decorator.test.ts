import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { listRecentVaultNotes } from "./recent-notes";
import { buildVaultGraph } from "@/lib/vault/graph";
import { vaultSearch } from "@/lib/vault/search";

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
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
  });

  afterEach(() => {
    resetVaultKeySessionForTests();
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

  test("locked session still lists legacy plaintext and encrypted placeholders", async () => {
    await inner.write(USER, "legacy.md", "# Legacy readable\n\nStill visible");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(USER, "locked.md", "# Secret\n\nEncrypted body");
    session.lock();

    const recent = await listRecentVaultNotes(USER, storage, 10);
    expect(recent.length).toBe(2);
    const legacy = recent.find((n) => n.path === "legacy.md");
    const locked = recent.find((n) => n.path === "locked.md");
    expect(legacy?.excerpt).toContain("Still visible");
    expect(legacy?.encrypted).toBeUndefined();
    expect(locked?.encrypted).toBe(true);
    expect(locked?.excerpt).toBe("");

    const graph = await buildVaultGraph(USER, storage);
    expect(graph.nodes.length).toBe(2);

    const searchLocked = await vaultSearch(USER, "visible", "fulltext", 5, storage);
    expect(searchLocked.some((r) => r.path === "legacy.md")).toBe(false);

    await session.unlock("pw");
    const searchUnlocked = await vaultSearch(USER, "visible", "fulltext", 5, storage);
    expect(searchUnlocked.some((r) => r.path === "legacy.md")).toBe(true);
  });
});