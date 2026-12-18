/**
 * Guest (local-guest) settings must persist on-device with ZERO calls to the
 * hosted settings / nostr endpoints that now require requireHostedUserId.
 *
 * These assertions must FAIL on cee5ae0 where InferenceSettingsPanel,
 * useAgentSettings, and NostrRelaySettings still fetch those APIs for guests.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import {
  bindAccountScope,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import {
  readClientAgentSettings,
  writeClientAgentSettings,
} from "@/lib/agent/permissions/client-storage";
import {
  DEFAULT_RELAY_SETTINGS,
  readLocalRelaySettings,
  writeLocalRelaySettings,
} from "@/lib/nostr/relay/relay-settings";
import {
  getClientProviderConsents,
  recordClientProviderConsent,
} from "@/lib/inference/credentials/client-consents";
import {
  readClientInferencePreferences,
  writeClientInferencePreferences,
} from "@/lib/inference/preferences/client-storage";

const GUEST_ID = "local-guest:guest-client-settings-zero-calls";

const GATED_PATH_FRAGMENTS = [
  "/api/settings/inference",
  "/api/settings/agent-permissions",
  "/api/identity/nostr/challenge",
  "/api/identity/nostr/link",
  "/api/identity/nostr/status",
  "/api/identity/nostr/disconnect",
  "/api/identity/nostr/relays",
] as const;

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocalStorage = globalThis.localStorage;
const originalEvent = globalThis.Event;
const originalCustomEvent = globalThis.CustomEvent;
const originalDispatchEvent = globalThis.dispatchEvent;
const originalAddEventListener = globalThis.addEventListener;
const originalRemoveEventListener = globalThis.removeEventListener;
const originalFetch = globalThis.fetch;

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
  addEventListener: dom.window.addEventListener.bind(dom.window),
  removeEventListener: dom.window.removeEventListener.bind(dom.window),
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const gatedFetchCalls: string[] = [];

const fetchMock = mock(
  async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    for (const fragment of GATED_PATH_FRAGMENTS) {
      if (url.includes(fragment)) {
        gatedFetchCalls.push(`${init?.method ?? "GET"} ${fragment}`);
      }
    }
    if (url.includes("/api/inference/catalogue")) {
      return new Response(
        JSON.stringify({ defaultProviderId: "openrouter", providers: [] }),
        { status: 200 },
      );
    }
    // Hosted settings/nostr must never be reached for guests — if called, 401.
    if (GATED_PATH_FRAGMENTS.some((f) => url.includes(f))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      });
    }
    return new Response("{}", { status: 404 });
  },
);

globalThis.fetch = fetchMock as unknown as typeof fetch;

mock.module("@/components/workspace/VaultModeProvider", () => ({
  useVaultMode: () => ({
    mode: "local",
    setMode: async () => {},
    userId: GUEST_ID,
    vaultCacheKey: `local:${GUEST_ID}:lk0`,
    vaultLockEpoch: 0,
  }),
}));

mock.module("@/lib/acceptance/acceptance-fetch", () => ({
  acceptanceFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
    _userId?: string | null,
  ) => fetchMock(input, init),
  hostedStorageFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
    _userId?: string | null,
  ) => fetchMock(input, init),
}));

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let InferenceSettingsPanel: typeof import("@/components/settings/InferenceSettingsPanel").InferenceSettingsPanel;
let AgentPermissionsSettingsPanel: typeof import("@/components/settings/AgentPermissionsSettingsPanel").AgentPermissionsSettingsPanel;
let NostrRelaySettings: typeof import("@/components/settings/NostrRelaySettings").NostrRelaySettings;
let NostrIdentitySettings: typeof import("@/components/settings/NostrIdentitySettings").NostrIdentitySettings;

beforeAll(async () => {
  const [reactDom, react, inference, perms, relays, identity] =
    await Promise.all([
      import("react-dom/client"),
      import("react"),
      import("@/components/settings/InferenceSettingsPanel"),
      import("@/components/settings/AgentPermissionsSettingsPanel"),
      import("@/components/settings/NostrRelaySettings"),
      import("@/components/settings/NostrIdentitySettings"),
    ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  InferenceSettingsPanel = inference.InferenceSettingsPanel;
  AgentPermissionsSettingsPanel = perms.AgentPermissionsSettingsPanel;
  NostrRelaySettings = relays.NostrRelaySettings;
  NostrIdentitySettings = identity.NostrIdentitySettings;
});

afterAll(async () => {
  Object.assign(globalThis as object, {
    window: originalWindow,
    document: originalDocument,
    localStorage: originalLocalStorage,
    Event: originalEvent,
    CustomEvent: originalCustomEvent,
    dispatchEvent: originalDispatchEvent,
    addEventListener: originalAddEventListener,
    removeEventListener: originalRemoveEventListener,
  });
  globalThis.fetch = originalFetch;
  await resetAccountScopeForTests();
  setAccountScopeStorageForTests(null);
  resetVaultKeySessionForTests(null);
});

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("guest client settings: local persistence with zero gated API calls", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    gatedFetchCalls.length = 0;
    fetchMock.mockClear();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    await resetAccountScopeForTests();
    resetVaultKeySessionForTests(null);
    await bindAccountScope({
      userId: GUEST_ID,
      rememberedUserId: GUEST_ID,
    });
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
  });

  afterEach(async () => {
    act(() => root.unmount());
    mountTarget.remove();
    resetVaultKeySessionForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("guest inference prefs + consents, agent permissions, and relays persist locally with zero gated fetches", async () => {
    writeClientInferencePreferences(GUEST_ID, {
      providerId: "openai",
      modelId: "gpt-4o-mini",
    });
    recordClientProviderConsent("openai", GUEST_ID, "2026-12-18T00:00:00.000Z");
    writeClientAgentSettings(GUEST_ID, {
      ...readClientAgentSettings(GUEST_ID),
      policy: {
        ...readClientAgentSettings(GUEST_ID).policy,
        allowUpdate: false,
        requireApprovalForWriteOnExisting: true,
      },
    });
    writeLocalRelaySettings(ls, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["wss://relay.guest.example"],
    });

    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(InferenceSettingsPanel),
          createElement(AgentPermissionsSettingsPanel),
          createElement(NostrRelaySettings),
          createElement(NostrIdentitySettings),
        ),
      );
    });
    await flushEffects();
    await flushEffects();

    expect(gatedFetchCalls, `unexpected gated calls: ${gatedFetchCalls.join(", ")}`).toEqual(
      [],
    );

    const prefs = readClientInferencePreferences(GUEST_ID);
    expect(prefs?.providerId).toBe("openai");
    expect(prefs?.modelId).toBe("gpt-4o-mini");
    expect(getClientProviderConsents(GUEST_ID).openai).toBe(
      "2026-12-18T00:00:00.000Z",
    );
    expect(readClientAgentSettings(GUEST_ID).policy.allowUpdate).toBe(false);
    expect(readLocalRelaySettings(ls)).toEqual({
      version: 1,
      syncEnabled: true,
      relayUrls: ["wss://relay.guest.example"],
    });
    // Guest Nostr account linking is disabled (needs hosted identity).
    expect(mountTarget.textContent).toMatch(/sign in|Clerk|hosted account|not available/i);
  });

  test("guest module helpers round-trip without touching DEFAULT_RELAY_SETTINGS identity", () => {
    expect(DEFAULT_RELAY_SETTINGS.syncEnabled).toBe(false);
    writeClientInferencePreferences(GUEST_ID, {
      providerId: "anthropic",
      modelId: "claude-sonnet",
    });
    expect(readClientInferencePreferences(GUEST_ID)).toEqual({
      providerId: "anthropic",
      modelId: "claude-sonnet",
    });
  });
});
