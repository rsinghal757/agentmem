import {
  describeVaultStorageContract,
  VAULT_CONTRACT_USER,
} from "./storage-contract";
import { InMemoryVaultStorage } from "./memory-storage";
import { DatabaseVaultStorage } from "./database-storage";

describeVaultStorageContract("InMemory", () => new InMemoryVaultStorage(), {
  beforeEachSetup: (storage) => {
    if (storage instanceof InMemoryVaultStorage) {
      storage.clear();
    }
  },
});

if (process.env.DATABASE_URL) {
  describeVaultStorageContract(
    "Database",
    () => new DatabaseVaultStorage(),
    {
      beforeEachSetup: async (storage) => {
        const paths = await storage.list(VAULT_CONTRACT_USER, "", true);
        for (const path of paths) {
          await storage.delete(VAULT_CONTRACT_USER, path);
        }
      },
    },
  );
}