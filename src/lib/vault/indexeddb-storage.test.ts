import { describe, expect, test, beforeEach } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { describeVaultStorageContract, VAULT_CONTRACT_USER } from "./storage-contract";
import { IndexedDbVaultStorage } from "./indexeddb-storage";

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

describe("IndexedDbVaultStorage metadata", () => {
  let storage: IndexedDbVaultStorage;

  beforeEach(async () => {
    storage = new IndexedDbVaultStorage(indexedDB);
    await storage.clear();
  });

  test("listWithUpdatedAt returns paths ordered by write time", async () => {
    await storage.write(VAULT_CONTRACT_USER, "a.md", "a");
    await storage.write(VAULT_CONTRACT_USER, "b.md", "b");

    const rows = await storage.listWithUpdatedAt(VAULT_CONTRACT_USER);
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md"]);
    expect(rows.every((r) => typeof r.updatedAt === "number")).toBe(true);
  });
});