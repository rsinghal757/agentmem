import { indexedDB } from "fake-indexeddb";
import {
  describeChatStorageContract,
  CHAT_CONTRACT_USER,
} from "./storage-contract";
import { InMemoryChatStorage } from "./memory-storage";
import { DatabaseChatStorage } from "./database-storage";
import { IndexedDbChatStorage } from "./indexeddb-storage";

describeChatStorageContract("InMemory", () => new InMemoryChatStorage(), {
  beforeEachSetup: (storage) => {
    if (storage instanceof InMemoryChatStorage) {
      storage.clear();
    }
  },
});

describeChatStorageContract(
  "IndexedDB",
  () =>
    new IndexedDbChatStorage(
      indexedDB,
      `agentmem-chat-contract-${crypto.randomUUID()}`,
    ),
);

if (process.env.DATABASE_URL) {
  describeChatStorageContract(
    "Database",
    () => new DatabaseChatStorage(),
    {
      beforeEachSetup: async (storage) => {
        const threads = await storage.listThreads(CHAT_CONTRACT_USER);
        for (const thread of threads) {
          await storage.deleteThread(CHAT_CONTRACT_USER, thread.id);
        }
      },
    },
  );
}
