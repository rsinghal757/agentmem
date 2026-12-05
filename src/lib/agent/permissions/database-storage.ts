import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userAgentSettings } from "@/db/schema";
import type { AgentSettings, AgentSettingsStorage } from "@/types/agent-permissions";
import { agentSettingsSchema } from "@/types/agent-permissions";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";

type DbResolver = typeof getDb;

export class DatabaseAgentSettingsStorage implements AgentSettingsStorage {
  constructor(private readonly resolveDb: DbResolver = getDb) {}

  private async requireDb() {
    const db = await this.resolveDb();
    return db ?? null;
  }

  async getSettings(userId: string): Promise<AgentSettings | null> {
    const db = await this.requireDb();
    if (!db) {
      return null;
    }
    const rows = await db
      .select()
      .from(userAgentSettings)
      .where(eq(userAgentSettings.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }
    const parsed = agentSettingsSchema.safeParse({
      policy: parseJson(row.policyJson),
      contextDisclosure: parseJson(row.contextDisclosureJson),
    });
    return parsed.success ? parsed.data : null;
  }

  async saveSettings(userId: string, settings: AgentSettings): Promise<AgentSettings> {
    const db = await this.requireDb();
    if (!db) {
      throw new Error("Database unavailable for agent settings");
    }
    const validated = agentSettingsSchema.parse(settings);
    const now = new Date();
    await db
      .insert(userAgentSettings)
      .values({
        userId,
        policyJson: JSON.stringify(validated.policy),
        contextDisclosureJson: JSON.stringify(validated.contextDisclosure),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userAgentSettings.userId,
        set: {
          policyJson: JSON.stringify(validated.policy),
          contextDisclosureJson: JSON.stringify(validated.contextDisclosure),
          updatedAt: now,
        },
      });
    return validated;
  }
}

export async function getAuthoritativeAgentSettings(
  userId: string,
  storage: AgentSettingsStorage,
): Promise<AgentSettings> {
  const stored = await storage.getSettings(userId);
  return stored ?? { ...DEFAULT_AGENT_SETTINGS };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

let defaultStorage: AgentSettingsStorage | null = null;

export function getAgentSettingsStorage(): AgentSettingsStorage {
  if (!defaultStorage) {
    defaultStorage = new DatabaseAgentSettingsStorage();
  }
  return defaultStorage;
}

export function setAgentSettingsStorage(storage: AgentSettingsStorage | null): void {
  defaultStorage = storage;
}