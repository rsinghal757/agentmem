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
  /**
   * Enable hosted ciphertext transport flag only when not already enabled (compare-and-set).
   * Returns false when the user already had encryption enabled.
   */
  tryEnableAtRestEncryption(userId: string): Promise<boolean>;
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

  async tryEnableAtRestEncryption(userId: string): Promise<boolean> {
    const db = await getDb();
    if (!db) {
      throw new Error("database_unavailable");
    }
    const existing = await this.getSettings(userId);
    if (existing?.atRestEncryptionEnabled) {
      return false;
    }
    const inserted = await db
      .insert(userVaultEncryptionSettings)
      .values({
        userId,
        atRestEncryptionEnabled: true,
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ userId: userVaultEncryptionSettings.userId });
    if (inserted.length > 0) {
      return true;
    }
    const after = await this.getSettings(userId);
    return after?.atRestEncryptionEnabled === true;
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

  async tryEnableAtRestEncryption(userId: string): Promise<boolean> {
    const existing = await this.getSettings(userId);
    if (existing?.atRestEncryptionEnabled) {
      return false;
    }
    this.byUser.set(userId, {
      atRestEncryptionEnabled: true,
      updatedAt: new Date(),
    });
    return true;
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