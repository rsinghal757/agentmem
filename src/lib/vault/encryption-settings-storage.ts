import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userVaultEncryptionSettings } from "@/db/schema";

export type VaultEncryptionServerSettings = {
  atRestEncryptionEnabled: boolean;
  updatedAt: Date | null;
};

export type VaultEncryptionSettingsStorage = {
  getSettings(userId: string): Promise<VaultEncryptionServerSettings | null>;
  setAtRestEncryptionEnabled(userId: string, enabled: boolean): Promise<void>;
};

export class DatabaseVaultEncryptionSettingsStorage implements VaultEncryptionSettingsStorage {
  async getSettings(userId: string): Promise<VaultEncryptionServerSettings | null> {
    const db = await getDb();
    if (!db) return null;
    const rows = await db
      .select()
      .from(userVaultEncryptionSettings)
      .where(eq(userVaultEncryptionSettings.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      atRestEncryptionEnabled: row.atRestEncryptionEnabled,
      updatedAt: row.updatedAt ?? null,
    };
  }

  async setAtRestEncryptionEnabled(userId: string, enabled: boolean): Promise<void> {
    const db = await getDb();
    if (!db) {
      throw new Error("database_unavailable");
    }
    await db
      .insert(userVaultEncryptionSettings)
      .values({
        userId,
        atRestEncryptionEnabled: enabled,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userVaultEncryptionSettings.userId,
        set: {
          atRestEncryptionEnabled: enabled,
          updatedAt: new Date(),
        },
      });
  }
}

export class MemoryVaultEncryptionSettingsStorage implements VaultEncryptionSettingsStorage {
  private readonly byUser = new Map<string, VaultEncryptionServerSettings>();

  async getSettings(userId: string): Promise<VaultEncryptionServerSettings | null> {
    return this.byUser.get(userId) ?? null;
  }

  async setAtRestEncryptionEnabled(userId: string, enabled: boolean): Promise<void> {
    this.byUser.set(userId, {
      atRestEncryptionEnabled: enabled,
      updatedAt: new Date(),
    });
  }
}

let defaultStorage: VaultEncryptionSettingsStorage | null = null;

export function getVaultEncryptionSettingsStorage(): VaultEncryptionSettingsStorage {
  if (!defaultStorage) {
    defaultStorage = new DatabaseVaultEncryptionSettingsStorage();
  }
  return defaultStorage;
}

/** Replace process-wide storage (tests only). */
export function setVaultEncryptionSettingsStorage(
  next: VaultEncryptionSettingsStorage | null,
): void {
  defaultStorage = next;
}