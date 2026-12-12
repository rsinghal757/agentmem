import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userVaultEncryptionSettings } from "@/db/schema";

export type VaultEncryptionServerSettings = {
  atRestEncryptionEnabled: boolean;
  updatedAt: Date | null;
};

export type TryEnableAtRestEncryptionResult =
  | { status: "enabled"; changed: boolean }
  | { status: "persist_failed" };

export type VaultEncryptionSettingsStorage = {
  getSettings(userId: string): Promise<VaultEncryptionServerSettings | null>;
  setAtRestEncryptionEnabled(userId: string, enabled: boolean): Promise<void>;
  /**
   * Upsert hosted ciphertext flag to enabled and verify persistence (including re-enable after disable).
   */
  tryEnableAtRestEncryption(userId: string): Promise<TryEnableAtRestEncryptionResult>;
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
    const rows = await db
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
      })
      .returning({ userId: userVaultEncryptionSettings.userId });
    if (rows.length === 0) {
      throw new Error("encryption_settings_persist_failed");
    }
  }

  async tryEnableAtRestEncryption(userId: string): Promise<TryEnableAtRestEncryptionResult> {
    const db = await getDb();
    if (!db) {
      throw new Error("database_unavailable");
    }
    const existing = await this.getSettings(userId);
    if (existing?.atRestEncryptionEnabled) {
      return { status: "enabled", changed: false };
    }
    try {
      await this.setAtRestEncryptionEnabled(userId, true);
    } catch {
      return { status: "persist_failed" };
    }
    const after = await this.getSettings(userId);
    if (!after?.atRestEncryptionEnabled) {
      return { status: "persist_failed" };
    }
    return { status: "enabled", changed: true };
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

  async tryEnableAtRestEncryption(userId: string): Promise<TryEnableAtRestEncryptionResult> {
    const existing = await this.getSettings(userId);
    if (existing?.atRestEncryptionEnabled) {
      return { status: "enabled", changed: false };
    }
    await this.setAtRestEncryptionEnabled(userId, true);
    const after = await this.getSettings(userId);
    if (!after?.atRestEncryptionEnabled) {
      return { status: "persist_failed" };
    }
    return { status: "enabled", changed: !existing?.atRestEncryptionEnabled };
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