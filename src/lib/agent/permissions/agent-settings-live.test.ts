import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  readClientAgentSettings,
  writeClientAgentSettings,
} from "./client-storage";
import { resolveLiveAgentSettings } from "./agent-settings-live";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";

describe("resolveLiveAgentSettings", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: mockStorage,
        dispatchEvent: () => true,
      },
    });
    mockStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: originalWindow,
    });
  });

  it("reads local storage on each call in local mode", () => {
    const userId = "live-settings-user";
    writeClientAgentSettings(userId, {
      ...DEFAULT_AGENT_SETTINGS,
      policy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        allowUpdate: false,
      },
    });

    const first = resolveLiveAgentSettings(userId, "local", DEFAULT_AGENT_SETTINGS);
    expect(first.policy.allowUpdate).toBe(false);

    writeClientAgentSettings(userId, {
      ...DEFAULT_AGENT_SETTINGS,
      policy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        allowUpdate: true,
      },
    });

    const second = resolveLiveAgentSettings(userId, "local", DEFAULT_AGENT_SETTINGS);
    expect(second.policy.allowUpdate).toBe(true);
    expect(readClientAgentSettings(userId).policy.allowUpdate).toBe(true);
  });
});