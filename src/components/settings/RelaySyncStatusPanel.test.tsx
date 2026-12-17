import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { Window } from "happy-dom";
import {
  isRelaySyncStatusPanelVisible,
  RelaySyncStatusPanel,
} from "./RelaySyncStatusPanel";
import {
  writeLocalRelaySettings,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";
import {
  patchRelaySyncRuntime,
  resetRelaySyncRuntimeForTests,
} from "@/lib/nostr/sync/sync-runtime-state";

mock.module("@/lib/vault/client/relay-sync-lifecycle", () => ({
  runClientRelaySyncNow: async () => undefined,
}));

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
});

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let createElement: ReactModule["createElement"];
let useState: ReactModule["useState"];

function panelInDom() {
  return dom.document.querySelector('[data-testid="relay-sync-status-panel"]');
}

beforeAll(async () => {
  const [reactDom, react] = await Promise.all([
    import("react-dom/client"),
    import("react"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  createElement = react.createElement;
  useState = react.useState;
});

describe("RelaySyncStatusPanel visibility", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;

  beforeEach(() => {
    resetRelaySyncRuntimeForTests();
    dom.window.localStorage.clear();
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    mountTarget.remove();
  });

  test("isRelaySyncStatusPanelVisible tracks sync flag and relays", () => {
    const off: RelaySettingsV1 = { version: 1, syncEnabled: false, relayUrls: [] };
    expect(isRelaySyncStatusPanelVisible(off)).toBe(false);
    const on: RelaySettingsV1 = {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://relay.example"],
    };
    expect(isRelaySyncStatusPanelVisible(on)).toBe(true);
  });

  test("controlled settings prop shows and hides without remount", async () => {
    function Host() {
      const [settings, setSettings] = useState<RelaySettingsV1>({
        version: 1,
        syncEnabled: false,
        relayUrls: [],
      });
      return createElement(
        "div",
        null,
        createElement(RelaySyncStatusPanel, { settings }),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "enable-sync",
            onClick: () =>
              setSettings({
                version: 1,
                syncEnabled: true,
                relayUrls: ["ws://127.0.0.1:9"],
              }),
          },
          "enable",
        ),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "disable-sync",
            onClick: () =>
              setSettings({ version: 1, syncEnabled: false, relayUrls: [] }),
          },
          "disable",
        ),
      );
    }

    await act(async () => {
      root.render(createElement(Host));
    });
    expect(panelInDom()).toBeNull();

    const enable = dom.document.querySelector(
      '[data-testid="enable-sync"]',
    ) as unknown as HTMLElement;
    await act(async () => {
      enable.click();
    });
    expect(panelInDom()).not.toBeNull();

    const disable = dom.document.querySelector(
      '[data-testid="disable-sync"]',
    ) as unknown as HTMLElement;
    await act(async () => {
      disable.click();
    });
    expect(panelInDom()).toBeNull();
  });

  test("shows decrypt failure warning when runtime snapshot reports failures", async () => {
    patchRelaySyncRuntime({ decryptFailureCount: 2 });
    const settings: RelaySettingsV1 = {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:7"],
    };
    await act(async () => {
      root.render(createElement(RelaySyncStatusPanel, { settings }));
    });
    const badge = dom.document.querySelector('[data-testid="decrypt-failure-badge"]');
    expect(badge?.textContent).toContain("2");
  });

  test("surfaces soft-ambiguous relay completeness in sync status", async () => {
    patchRelaySyncRuntime({ completenessAmbiguous: true, lastSyncedAt: null });
    const settings: RelaySettingsV1 = {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:9"],
    };
    await act(async () => {
      root.render(createElement(RelaySyncStatusPanel, { settings }));
    });
    const badge = dom.document.querySelector(
      '[data-testid="relay-completeness-ambiguous"]',
    );
    expect(badge?.textContent).toMatch(/soft-ambiguous/i);
    expect(panelInDom()?.textContent).toMatch(/Partial sync/i);
  });

  test("standalone panel reacts to writeLocalRelaySettings in same tab", async () => {
    await act(async () => {
      root.render(createElement(RelaySyncStatusPanel));
    });
    expect(panelInDom()).toBeNull();

    writeLocalRelaySettings(dom.window.localStorage, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:8"],
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(panelInDom()).not.toBeNull();

    writeLocalRelaySettings(dom.window.localStorage, {
      version: 1,
      syncEnabled: false,
      relayUrls: [],
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(panelInDom()).toBeNull();
  });
});