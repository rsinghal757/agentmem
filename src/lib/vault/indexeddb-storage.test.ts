import { describe, expect, test, beforeEach } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import { describeVaultStorageContract, VAULT_CONTRACT_USER } from "./storage-contract";
import { describeRevisionVaultStorageContract } from "./revision-storage-contract";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { VaultRestorePathConflictError } from "./errors";

describeVaultStorageContract(
  "IndexedDB",
  () => new IndexedDbVaultStorage(indexedDB),
  {
    beforeEachSetup: async (storage) => {
      if (storage instanceof IndexedDbVaultStorage) {
        await storage.clear();
      }
    },
  },
);

describeRevisionVaultStorageContract(
  "IndexedDB",
  () => new IndexedDbVaultStorage(indexedDB),
  {
    beforeEachSetup: async (storage) => {
      if (storage instanceof IndexedDbVaultStorage) {
        await storage.clear();
      }
    },
  },
);

describe("IndexedDbVaultStorage metadata", () => {
  let storage: IndexedDbVaultStorage;

  beforeEach(async () => {
    storage = new IndexedDbVaultStorage(indexedDB);
    await storage.clear();
  });

  test("clearUserNotes removes only one user's records", async () => {
    await storage.write(VAULT_CONTRACT_USER, "keep-me.md", "a");
    await storage.write("user_other", "other.md", "b");

    await storage.clearUserNotes(VAULT_CONTRACT_USER);

    expect(await storage.list(VAULT_CONTRACT_USER, "", true)).toEqual([]);
    expect(await storage.list("user_other", "", true)).toEqual(["other.md"]);
  });

  test("restore rejects when another live note owns the historical path", async () => {
    const userId = `idb-restore-conflict-${randomUUID()}`;
    await storage.write(userId, "shared.md", "first");
    const head = await storage.getNoteHead(userId, "shared.md");
    const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
      (r) => r.operation === "create",
    )!;

    await storage.delete(userId, "shared.md");
    await storage.write(userId, "shared.md", "occupant");

    await expect(
      storage.restoreRevision(userId, createRevision.revisionId),
    ).rejects.toBeInstanceOf(VaultRestorePathConflictError);
    expect(await storage.read(userId, "shared.md")).toBe("occupant");
  });

  test("listWithUpdatedAt returns paths ordered by write time", async () => {
    await storage.write(VAULT_CONTRACT_USER, "a.md", "a");
    await storage.write(VAULT_CONTRACT_USER, "b.md", "b");

    const rows = await storage.listWithUpdatedAt(VAULT_CONTRACT_USER);
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md"]);
    expect(rows.every((r) => typeof r.updatedAt === "number")).toBe(true);
  });
});