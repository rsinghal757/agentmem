import type {
  InferencePreferencesStorage,
  UserInferencePreferences,
} from "@/types/inference-preferences";

/** In-memory inference preferences for unit tests. */
export class InMemoryInferencePreferencesStorage
  implements InferencePreferencesStorage
{
  private readonly byUser = new Map<string, UserInferencePreferences>();

  async getPreferences(userId: string): Promise<UserInferencePreferences | null> {
    return this.byUser.get(userId) ?? null;
  }

  async savePreferences(
    userId: string,
    preferences: Pick<
      UserInferencePreferences,
      "providerId" | "modelId" | "providerConsents"
    >,
  ): Promise<UserInferencePreferences> {
    const record: UserInferencePreferences = {
      ...preferences,
      updatedAt: new Date(),
    };
    this.byUser.set(userId, record);
    return record;
  }

  clear(): void {
    this.byUser.clear();
  }
}