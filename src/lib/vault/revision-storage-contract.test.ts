import { InMemoryVaultStorage } from "./memory-storage";
import { describeRevisionVaultStorageContract } from "./revision-storage-contract";

describeRevisionVaultStorageContract("InMemory", () => new InMemoryVaultStorage(), {
  beforeEachSetup: (storage) => {
    if (storage instanceof InMemoryVaultStorage) {
      storage.clear();
    }
  },
});