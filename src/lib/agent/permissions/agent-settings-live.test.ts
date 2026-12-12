import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  bindAccountScope,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import {
  readClientAgentSettings,
  writeClientAgentSettings,
} from "./client-storage";
import { resolveLiveAgentSettings } from "./agent-settings-live";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("resolveLiveAgentSettings", () => {
  const previousLocalStorage = globalThis.localStorage;

  beforeEach(async () => {
    ensureAccountRuntimeTeardownRegistered();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(memoryStorage());
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {},
      },
    });
  });

  afterEach(async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: previousLocalStorage,
    });
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  it("reads local storage on each call in local mode", async () => {
    const userId = "live-settings-user";
    await bindAccountScope({ userId });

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
