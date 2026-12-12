import type {
  InferencePreferencesStorage,
  UserInferencePreferences,
} from "@/types/inference-preferences";
import { DatabaseInferencePreferencesStorage } from "./database-storage";
import { InMemoryInferencePreferencesStorage } from "./memory-storage";

let defaultStorage: InferencePreferencesStorage | null = null;
const memoryFallback = new InMemoryInferencePreferencesStorage();

/**
 * Prefer Postgres; when the database is unavailable (common in accountless
 * local production without DATABASE_URL), fall back to process memory so
 * guest BYOK consent still persists for the lifetime of the server.
 */
class DatabaseWithMemoryFallbackPreferencesStorage
  implements InferencePreferencesStorage
{
  private readonly database = new DatabaseInferencePreferencesStorage();

  async getPreferences(userId: string): Promise<UserInferencePreferences | null> {
    try {
      const fromDb = await this.database.getPreferences(userId);
      if (fromDb) return fromDb;
    } catch {
      // fall through
    }
    return memoryFallback.getPreferences(userId);
  }

  async savePreferences(
    userId: string,
    preferences: Pick<
      UserInferencePreferences,
      "providerId" | "modelId" | "providerConsents"
    >,
  ): Promise<UserInferencePreferences> {
    try {
      return await this.database.savePreferences(userId, preferences);
    } catch {
      return memoryFallback.savePreferences(userId, preferences);
    }
  }
}

export function getInferencePreferencesStorage(): InferencePreferencesStorage {
  if (!defaultStorage) {
    defaultStorage = new DatabaseWithMemoryFallbackPreferencesStorage();
  }
  return defaultStorage;
}

/** Replace process-wide inference preferences storage (tests only). */
export function setInferencePreferencesStorage(
  storage: InferencePreferencesStorage | null,
): void {
  defaultStorage = storage;
}