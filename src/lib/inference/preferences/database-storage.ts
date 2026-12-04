import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userInferenceSettings } from "@/db/schema";
import type {
  InferencePreferencesStorage,
  UserInferencePreferences,
} from "@/types/inference-preferences";

type DbResolver = typeof getDb;

/** PostgreSQL-backed per-user inference preferences. */
export class DatabaseInferencePreferencesStorage
  implements InferencePreferencesStorage
{
  constructor(private readonly resolveDb: DbResolver = getDb) {}

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      return null;
    }
    return db;
  }

  async getPreferences(userId: string): Promise<UserInferencePreferences | null> {
    const db = await this.requireDb();
    if (!db) {
      return null;
    }

    const rows = await db
      .select()
      .from(userInferenceSettings)
      .where(eq(userInferenceSettings.userId, userId))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      providerId: row.providerId,
      modelId: row.modelId,
      providerConsents: parseConsentsJson(row.providerConsents),
      updatedAt: row.updatedAt ?? new Date(),
    };
  }

  async savePreferences(
    userId: string,
    preferences: Pick<
      UserInferencePreferences,
      "providerId" | "modelId" | "providerConsents"
    >,
  ): Promise<UserInferencePreferences> {
    const db = await this.requireDb();
    if (!db) {
      throw new Error("Database unavailable for inference preferences");
    }

    const now = new Date();
    await db
      .insert(userInferenceSettings)
      .values({
        userId,
        providerId: preferences.providerId,
        modelId: preferences.modelId,
        providerConsents: JSON.stringify(preferences.providerConsents),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userInferenceSettings.userId,
        set: {
          providerId: preferences.providerId,
          modelId: preferences.modelId,
          providerConsents: JSON.stringify(preferences.providerConsents),
          updatedAt: now,
        },
      });

    return {
      ...preferences,
      updatedAt: now,
    };
  }
}

function parseConsentsJson(value: string | null): Record<string, string> {
  if (!value) {
    return {};
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    return {};
  }
  return {};
}