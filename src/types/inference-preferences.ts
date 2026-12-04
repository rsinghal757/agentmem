/** Per-user inference selection and disclosure consents (provider id → ISO timestamp). */
export interface UserInferencePreferences {
  providerId: string;
  modelId: string;
  /** Providers the user explicitly allowed to receive vault/chat context. */
  providerConsents: Record<string, string>;
  updatedAt: Date;
}

export interface InferencePreferencesStorage {
  getPreferences(userId: string): Promise<UserInferencePreferences | null>;
  savePreferences(
    userId: string,
    preferences: Pick<UserInferencePreferences, "providerId" | "modelId" | "providerConsents">,
  ): Promise<UserInferencePreferences>;
}