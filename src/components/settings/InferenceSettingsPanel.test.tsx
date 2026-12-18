/**
 * Item 5 regression: BYOK consent must never be pre-ticked on settings API
 * failure, and CONSENT_REQUIRED must not be swallowed as a successful save.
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

const TEST_USER_ID = "local-guest:inference-panel";
/** Hosted/Clerk identity for server CONSENT_REQUIRED path (guests never hit that API). */
const HOSTED_USER_ID = "user_item5_consent_hosted";

let mockVaultUserId = TEST_USER_ID;

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocalStorage = globalThis.localStorage;
const originalEvent = globalThis.Event;
const originalCustomEvent = globalThis.CustomEvent;
const originalDispatchEvent = globalThis.dispatchEvent;
const originalAddEventListener = globalThis.addEventListener;
const originalRemoveEventListener = globalThis.removeEventListener;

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

const fetchMock = mock(
  async (
    _input: RequestInfo | URL,
    _init?: RequestInit,
  ): Promise<Response> => new Response("{}", { status: 500 }),
);

mock.module("@/components/workspace/VaultModeProvider", () => ({
  useVaultMode: () => ({
    mode: "local",
    setMode: async () => {},
    userId: mockVaultUserId,
    vaultCacheKey: `local:${mockVaultUserId}:lk0`,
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
let InferenceSettingsPanel: typeof import("./InferenceSettingsPanel").InferenceSettingsPanel;

beforeAll(async () => {
  const [reactDom, react, panel] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./InferenceSettingsPanel"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  InferenceSettingsPanel = panel.InferenceSettingsPanel;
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

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(
    new dom.window.Event("input", { bubbles: true }) as unknown as Event,
  );
  input.dispatchEvent(
    new dom.window.Event("change", { bubbles: true }) as unknown as Event,
  );
}

function asInput(el: unknown): HTMLInputElement {
  return el as HTMLInputElement;
}

function asButton(el: unknown): HTMLButtonElement {
  return el as HTMLButtonElement;
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("InferenceSettingsPanel consent hardening (Item 5)", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    fetchMock.mockReset();
    mockVaultUserId = TEST_USER_ID;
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
      userId: TEST_USER_ID,
      rememberedUserId: TEST_USER_ID,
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

  test("settings API failure does not pre-tick consent checkbox", async () => {
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    );

    await act(async () => {
      root.render(createElement(InferenceSettingsPanel));
    });
    await flushEffects();

    const byokRadio = asInput(
      Array.from(mountTarget.querySelectorAll('input[type="radio"]')).find(
        (el) => el.parentElement?.textContent?.includes("BYOK"),
      ),
    );
    expect(byokRadio).toBeTruthy();
    await act(async () => {
      byokRadio.click();
    });
    await flushEffects();

    const consent = asInput(mountTarget.querySelector('input[type="checkbox"]'));
    expect(consent).toBeTruthy();
    expect(consent.checked).toBe(false);
  });

  test("CONSENT_REQUIRED is not swallowed and does not save the key", async () => {
    // Server CONSENT_REQUIRED applies to hosted identities; guests never call
    // `/api/settings/inference` after requireHostedUserId gating (local consent only).
    mockVaultUserId = HOSTED_USER_ID;
    await resetAccountScopeForTests();
    await bindAccountScope({
      userId: HOSTED_USER_ID,
      rememberedUserId: HOSTED_USER_ID,
    });

    let putCount = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/inference/catalogue")) {
        return new Response(
          JSON.stringify({ defaultProviderId: "openrouter", providers: [] }),
          { status: 200 },
        );
      }
      if (
        url.includes("/api/settings/inference") &&
        (!init?.method || init.method === "GET")
      ) {
        return new Response(
          JSON.stringify({
            providerId: "openai",
            modelId: "",
            providerConsents: {},
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/settings/inference") && init?.method === "PUT") {
        putCount += 1;
        return new Response(
          JSON.stringify({
            error: "CONSENT_REQUIRED",
            message:
              "You must confirm that note and chat context may be sent to this provider.",
          }),
          { status: 400 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    await act(async () => {
      root.render(createElement(InferenceSettingsPanel));
    });
    await flushEffects();

    const byokRadio = asInput(
      Array.from(mountTarget.querySelectorAll('input[type="radio"]')).find(
        (el) => el.parentElement?.textContent?.includes("BYOK"),
      ),
    );
    await act(async () => {
      byokRadio.click();
    });
    await flushEffects();

    const model = asInput(
      mountTarget.querySelector('input[placeholder="gpt-4o-mini"]'),
    );
    const apiKey = asInput(mountTarget.querySelector('input[type="password"]'));
    await act(async () => {
      setNativeInputValue(model, "gpt-4o-mini");
      setNativeInputValue(apiKey, "sk-test-key-not-live");
    });

    const saveBtn = asButton(
      Array.from(mountTarget.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Save BYOK"),
      ),
    );

    // Unchecked consent → client-side refusal; key must not be saved.
    await act(async () => {
      saveBtn.click();
    });
    await flushEffects();
    expect(mountTarget.textContent).toMatch(/must confirm|consent/i);
    expect(mountTarget.textContent).not.toMatch(/BYOK credentials saved/i);
    expect(putCount).toBe(0);

    const consent = asInput(mountTarget.querySelector('input[type="checkbox"]'));
    await act(async () => {
      consent.click();
    });
    await flushEffects();

    await act(async () => {
      saveBtn.click();
    });
    await flushEffects();

    expect(putCount).toBe(1);
    expect(mountTarget.textContent).toMatch(
      /must confirm|CONSENT_REQUIRED|consent/i,
    );
    expect(mountTarget.textContent).not.toMatch(/BYOK credentials saved/i);
  });
});
