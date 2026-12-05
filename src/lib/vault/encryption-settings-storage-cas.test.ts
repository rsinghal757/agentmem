import { describe, expect, test } from "bun:test";
import { MemoryVaultEncryptionSettingsStorage } from "./encryption-settings-storage";

describe("hosted encryption settings CAS", () => {
  test("tryEnableAtRestEncryption enables once", async () => {
    const storage = new MemoryVaultEncryptionSettingsStorage();
    const userId = "u1";
    expect(await storage.tryEnableAtRestEncryption(userId)).toEqual({
      status: "enabled",
      changed: true,
    });
    expect(await storage.tryEnableAtRestEncryption(userId)).toEqual({
      status: "enabled",
      changed: false,
    });
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(true);
  });

  test("re-enable after disable flips hosted flag back on", async () => {
    const storage = new MemoryVaultEncryptionSettingsStorage();
    const userId = "re-enable";
    await storage.setAtRestEncryptionEnabled(userId, true);
    await storage.setAtRestEncryptionEnabled(userId, false);
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(false);

    const result = await storage.tryEnableAtRestEncryption(userId);
    expect(result).toEqual({ status: "enabled", changed: true });
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(true);
  });

  test("concurrent tryEnable from two callers still ends enabled once", async () => {
    const storage = new MemoryVaultEncryptionSettingsStorage();
    const userId = "u2";
    const results = await Promise.all([
      storage.tryEnableAtRestEncryption(userId),
      storage.tryEnableAtRestEncryption(userId),
    ]);
    expect(results.some((r) => r.status === "enabled" && r.changed)).toBe(true);
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(true);
  });

  test("persist_failed when storage does not retain enabled flag", async () => {
    class NoopEnableWriteStorage extends MemoryVaultEncryptionSettingsStorage {
      override async setAtRestEncryptionEnabled(_userId: string, _enabled: boolean): Promise<void> {
        /* simulated write failure */
      }
    }
    const storage = new NoopEnableWriteStorage();
    const userId = "broken";
    const result = await storage.tryEnableAtRestEncryption(userId);
    expect(result).toEqual({ status: "persist_failed" });
  });
});