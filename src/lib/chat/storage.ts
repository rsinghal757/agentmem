import type { ChatStorage } from "@/types/chat";
import { DatabaseChatStorage } from "./database-storage";

let defaultChatStorage: ChatStorage | null = null;

/** Default chat storage (PostgreSQL). Injectable for tests via {@link setChatStorage}. */
export function getChatStorage(): ChatStorage {
  if (!defaultChatStorage) {
    defaultChatStorage = new DatabaseChatStorage();
  }
  return defaultChatStorage;
}

/** Replace the process-wide chat storage instance (tests only). */
export function setChatStorage(storage: ChatStorage | null): void {
  defaultChatStorage = storage;
}