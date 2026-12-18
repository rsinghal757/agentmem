/**
 * Item 3: With Clerk configured and the user signed out, encryption settings
 * must resolve the real local-guest identity, make ZERO hosted-policy calls,
 * and keep enable / unlock working on-device (disable via session API only).
 *
 * These assertions must FAIL on d6902fc where VaultEncryptionSettingsClerkBridge
 * passes `user?.id ?? null` and still calls /api/vault/encryption because
 * canAttemptHostedStorageAuth() is true whenever the Clerk publishable key is set.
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
  getActiveAccountUserId,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { rememberVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { setOfflineVaultUserStorageForTests } from "@/lib/vault/client/offline-vault-user";

const GUEST_ID = "local-guest:encryption-settings-clerk-signed-out";
const PASSPHRASE = "guest-encryption-passphrase-ok";

const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocalStorage = globalThis.localStorage;
const originalEvent = globalThis.Event;
const originalCustomEvent = globalThis.CustomEvent;
const originalDispatchEvent = globalThis.dispatchEvent;
const originalAddEventListener = globalThis.addEventListener;
const originalRemoveEventListener = globalThis.removeEventListener;
const originalFetch = globalThis.fetch;
const originalCrypto = globalThis.crypto;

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

// happy-dom may lack Web Crypto; vault enable needs it.
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", {
    value: originalCrypto,
    configurable: true,
  });
}

const hostedPolicyCalls: string[] = [];
const prepareAtRestCalls: string[] = [];

const fetchMock = mock(
  async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    if (url.includes("/api/vault/encryption")) {
      hostedPolicyCalls.push(`${init?.method ?? "GET"} /api/vault/encryption`);
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      });
    }
    return new Response("{}", { status: 404 });
  },
);

globalThis.fetch = fetchMock as unknown as typeof fetch;

// Mock the local Clerk bridge — not `@clerk/nextjs` directly. Other suites
// (e.g. OnboardingDialog) stub `@clerk/nextjs` with a partial export surface;
// bun keeps that stub, so a later `useAuth` import from `@clerk/nextjs` fails.
mock.module("@/lib/clerk/use-clerk-auth", () => ({
  useAuth: () => ({
    userId: null,
    isSignedIn: false,
    isLoaded: true,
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
let VaultEncryptionSettings: typeof import("./VaultEncryptionSettings").VaultEncryptionSettings;
let getVaultKeySession: typeof import("@/lib/crypto/vault-session").getVaultKeySession;
let setPrepareLocalVaultEncryptionAtRestForTests: typeof import("./VaultEncryptionSettings").setPrepareLocalVaultEncryptionAtRestForTests;
let getLastVaultEncryptionEnablePromiseForTests: typeof import("./VaultEncryptionSettings").getLastVaultEncryptionEnablePromiseForTests;
let getLastVaultUnlockPromiseForTests: typeof import("@/components/vault/VaultUnlockPanel").getLastVaultUnlockPromiseForTests;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3_guest_enc";
  const [reactDom, react, settings, session, unlockPanel] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./VaultEncryptionSettings"),
    import("@/lib/crypto/vault-session"),
    import("@/components/vault/VaultUnlockPanel"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  VaultEncryptionSettings = settings.VaultEncryptionSettings;
  setPrepareLocalVaultEncryptionAtRestForTests =
    settings.setPrepareLocalVaultEncryptionAtRestForTests;
  getLastVaultEncryptionEnablePromiseForTests =
    settings.getLastVaultEncryptionEnablePromiseForTests;
  getLastVaultUnlockPromiseForTests =
    unlockPanel.getLastVaultUnlockPromiseForTests;
  getVaultKeySession = session.getVaultKeySession;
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
  if (previousPublishable !== undefined) {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
  } else {
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  }
  setPrepareLocalVaultEncryptionAtRestForTests(null);
  await resetAccountScopeForTests();
  setAccountScopeStorageForTests(null);
  setOfflineVaultUserStorageForTests(null);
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

describe("VaultEncryptionSettings: Clerk configured + signed out guest", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3_guest_enc";
    hostedPolicyCalls.length = 0;
    prepareAtRestCalls.length = 0;
    fetchMock.mockClear();
    // Local seam — immune to bun mock.module ordering across suites.
    setPrepareLocalVaultEncryptionAtRestForTests(async (userId) => {
      prepareAtRestCalls.push(userId);
    });
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    await resetAccountScopeForTests();
    resetVaultKeySessionForTests(null);
    rememberVaultUserId(GUEST_ID);
    await bindAccountScope({
      userId: GUEST_ID,
      rememberedUserId: GUEST_ID,
    });
    expect(getActiveAccountUserId()).toBe(GUEST_ID);
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    mountTarget.remove();
    setPrepareLocalVaultEncryptionAtRestForTests(null);
    resetVaultKeySessionForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setOfflineVaultUserStorageForTests(null);
  });

  test("resolves local-guest identity, zero hosted-policy calls, enable/disable/unlock locally", async () => {
    await act(async () => {
      root.render(createElement(VaultEncryptionSettings));
    });
    await flushEffects();
    await flushEffects();

    expect(
      hostedPolicyCalls,
      `unexpected hosted policy calls on mount: ${hostedPolicyCalls.join(", ")}`,
    ).toEqual([]);
    expect(mountTarget.textContent).not.toMatch(/Hosted policy not synced/i);
    expect(mountTarget.textContent).not.toMatch(/Unauthorized/i);

    const enableBtn = asButton(
      Array.from(mountTarget.querySelectorAll("button")).find(
        (el) => el.getAttribute("data-testid") === "enable-vault-encryption",
      ),
    );
    expect(enableBtn).toBeTruthy();

    const ack = asInput(mountTarget.querySelector('input[type="checkbox"]'));
    expect(ack).toBeTruthy();
    await act(async () => {
      ack.click();
    });

    const inputs = Array.from(
      mountTarget.querySelectorAll('input[type="password"]'),
    ).map((el) => asInput(el));
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      setNativeInputValue(inputs[0]!, PASSPHRASE);
      setNativeInputValue(inputs[1]!, PASSPHRASE);
    });

    // Await the Enable handler's promise (not a retry-until-pass poll).
    await act(async () => {
      enableBtn.click();
      const enablePromise = getLastVaultEncryptionEnablePromiseForTests();
      expect(enablePromise, "enable click must start handleEnable").toBeTruthy();
      await enablePromise!;
    });

    expect(
      hostedPolicyCalls,
      `hosted policy calls after enable: ${hostedPolicyCalls.join(", ")}`,
    ).toEqual([]);
    // Strict GUEST_ID proof — same as the old prepareAtRestCalls assertion;
    // fails on d6902fc when signed-out bridge left userId null (never called).
    expect(prepareAtRestCalls).toEqual([GUEST_ID]);
    expect(getVaultKeySession().isEncryptionEnabled()).toBe(true);
    expect(getVaultKeySession().isUnlocked()).toBe(true);
    expect(mountTarget.textContent).not.toMatch(/Hosted policy not synced/i);

    // Lock + unlock locally (no hosted policy).
    const lockBtn = asButton(
      Array.from(mountTarget.querySelectorAll("button")).find(
        (el) => el.getAttribute("data-testid") === "lock-vault-session",
      ),
    );
    expect(lockBtn).toBeTruthy();
    await act(async () => {
      lockBtn.click();
    });
    await flushEffects();
    expect(getVaultKeySession().isUnlocked()).toBe(false);

    const unlockInput = asInput(
      mountTarget.querySelector(
        '[data-testid="vault-unlock-panel"] input[type="password"]',
      ),
    );
    const unlockBtn = asButton(
      Array.from(
        mountTarget.querySelectorAll('[data-testid="vault-unlock-panel"] button'),
      )[0],
    );
    expect(unlockInput).toBeTruthy();
    expect(unlockBtn).toBeTruthy();
    // Commit passphrase before click — same-act set+click can unlock with "".
    await act(async () => {
      setNativeInputValue(unlockInput, PASSPHRASE);
    });
    // Await the Unlock handler's promise (not a retry-until-pass poll).
    await act(async () => {
      unlockBtn.click();
      const unlockPromise = getLastVaultUnlockPromiseForTests();
      expect(unlockPromise, "unlock click must start handleUnlock").toBeTruthy();
      await unlockPromise!;
    });
    expect(getVaultKeySession().isUnlocked()).toBe(true);

    // Disable via the existing session API (no UI disable path on `dev` —
    // `disableEncryptionPreference` has no production callers). A settings
    // button was rejected: it left existing ciphertext with no unlock path.
    // Asserting the session API keeps the same local-first guarantees
    // (flag false, zero hosted-policy calls) at least as strictly as a click.
    expect(
      mountTarget.querySelector('[data-testid="disable-vault-encryption"]'),
    ).toBeNull();
    getVaultKeySession().disableEncryptionPreference();
    expect(getVaultKeySession().isEncryptionEnabled()).toBe(false);
    expect(
      hostedPolicyCalls,
      `hosted policy calls after disable: ${hostedPolicyCalls.join(", ")}`,
    ).toEqual([]);
  });
});
