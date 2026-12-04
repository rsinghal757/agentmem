"use client";

import type { AgentSettings } from "@/types/agent-permissions";
import { agentSettingsSchema } from "@/types/agent-permissions";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";
import { notifyAgentSettingsChanged } from "./agent-settings-events";

const STORAGE_PREFIX = "agentmem:agent-settings:";

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

export function readClientAgentSettings(userId: string): AgentSettings {
  if (typeof window === "undefined") {
    return { ...DEFAULT_AGENT_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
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
  if (typeof window === "undefined") {
    return;
  }
  const validated = agentSettingsSchema.parse(settings);
  window.localStorage.setItem(storageKey(userId), JSON.stringify(validated));
  notifyAgentSettingsChanged(userId);
}