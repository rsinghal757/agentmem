"use client";

import type { AgentSettings } from "@/types/agent-permissions";
import { agentSettingsSchema } from "@/types/agent-permissions";
import { getAccountScopedStorageDriver } from "@/lib/account/account-scope";
import type { StorageDriver } from "@/lib/account/user-scoped-storage";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";
import { notifyAgentSettingsChanged } from "./agent-settings-events";

/** Logical key remapped via getAccountScopedStorageDriver → `…::user:<userId>`. */
export const AGENT_SETTINGS_STORAGE_KEY = "0xmem.agent.settings.v1";

/** Legacy per-user key written before account-scoped driver migration. */
function legacyStorageKey(userId: string): string {
  return `agentmem:agent-settings:${userId}`;
}

function resolveDriver(userId: string): StorageDriver | null {
  if (!userId) {
    return null;
  }
  return getAccountScopedStorageDriver(userId);
}

/** Other test suites may stub a partial Storage; only use a complete driver. */
function legacyBrowserStorage(): StorageDriver | null {
  const storage = globalThis.localStorage as StorageDriver | undefined;
  if (
    !storage ||
    typeof storage.getItem !== "function" ||
    typeof storage.setItem !== "function" ||
    typeof storage.removeItem !== "function"
  ) {
    return null;
  }
  return storage;
}

function migrateLegacyIfNeeded(userId: string, driver: StorageDriver): void {
  if (driver.getItem(AGENT_SETTINGS_STORAGE_KEY) != null) {
    return;
  }
  const browser = legacyBrowserStorage();
  if (!browser) {
    return;
  }
  const legacy = browser.getItem(legacyStorageKey(userId));
  if (legacy == null) {
    return;
  }
  driver.setItem(AGENT_SETTINGS_STORAGE_KEY, legacy);
  browser.removeItem(legacyStorageKey(userId));
}

export function readClientAgentSettings(userId: string): AgentSettings {
  const driver = resolveDriver(userId);
  if (!driver) {
    return { ...DEFAULT_AGENT_SETTINGS };
  }
  try {
    migrateLegacyIfNeeded(userId, driver);
    const raw = driver.getItem(AGENT_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_AGENT_SETTINGS };
    }
    const parsed = agentSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { ...DEFAULT_AGENT_SETTINGS };
  } catch {
    return { ...DEFAULT_AGENT_SETTINGS };
  }
}

export function writeClientAgentSettings(
  userId: string,
  settings: AgentSettings,
): void {
  const driver = resolveDriver(userId);
  if (!driver) {
    return;
  }
  const validated = agentSettingsSchema.parse(settings);
  driver.setItem(AGENT_SETTINGS_STORAGE_KEY, JSON.stringify(validated));
  legacyBrowserStorage()?.removeItem(legacyStorageKey(userId));
  notifyAgentSettingsChanged(userId);
}
