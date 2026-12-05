import { describe, expect, test } from "bun:test";
import { MemoryVaultEncryptionSettingsStorage } from "./encryption-settings-storage";

describe("hosted encryption settings CAS", () => {
  test("tryEnableAtRestEncryption enables once", async () => {
    const storage = new MemoryVaultEncryptionSettingsStorage();
    const userId = "u1";
    expect(await storage.tryEnableAtRestEncryption(userId)).toBe(true);
    expect(await storage.tryEnableAtRestEncryption(userId)).toBe(false);
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(true);
  });

  test("concurrent tryEnable from two callers still ends enabled once", async () => {
    const storage = new MemoryVaultEncryptionSettingsStorage();
    const userId = "u2";
    const results = await Promise.all([
      storage.tryEnableAtRestEncryption(userId),
      storage.tryEnableAtRestEncryption(userId),
    ]);
    expect(results.some(Boolean)).toBe(true);
    expect((await storage.getSettings(userId))?.atRestEncryptionEnabled).toBe(true);
  });
});