import { describe, expect, test, mock, beforeEach, afterEach, beforeAll } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { Window } from "happy-dom";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
} from "@/lib/account/account-scope";
import { scopedStorageKey } from "@/lib/account/user-scoped-storage";
import {
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  writeLocalNostrKeyRecord,
  type LocalKeyStorageDriver,
} from "@/lib/nostr/local-key-storage";
import { STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE } from "@/lib/nostr/local-key-confirmation";
import { getNostrSigner, setNostrSigner } from "@/lib/nostr/signer";
import { npubEncode } from "nostr-tools/nip19";

const TEST_USER_ID = "nostr-settings-user";

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
  crypto: dom.window.crypto,
  navigator: dom.window.navigator,
});

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");
type SettingsModule = typeof import("./NostrIdentitySettings");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let createElement: ReactModule["createElement"];
let NostrIdentitySettings: SettingsModule["NostrIdentitySettings"];

beforeAll(async () => {
  const [reactDom, react, settings] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./NostrIdentitySettings"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  createElement = react.createElement;
  NostrIdentitySettings = settings.NostrIdentitySettings;
});

function accountDriver(): LocalKeyStorageDriver {
  return getAccountScopedStorageDriver(TEST_USER_ID, dom.window.localStorage)!;
}

async function seedStoredKey(secretKey = generateSecretKey()) {
  await writeLocalNostrKeyRecord(accountDriver(), secretKey, true);
  return secretKey;
}

describe("NostrIdentitySettings", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    setNostrSigner(null);
    dom.window.localStorage.clear();
    await resetAccountScopeForTests();
    await bindAccountScope({
      userId: TEST_USER_ID,
      rememberedUserId: TEST_USER_ID,
    });
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ linked: false }), { status: 200 }),
    ) as unknown as typeof fetch;
  });

  afterEach(async () => {
    act(() => root.unmount());
    mountTarget.remove();
    setNostrSigner(null);
    await resetAccountScopeForTests();
    globalThis.fetch = originalFetch;
  });

  test("renders signer panel and wrapped storage warning", async () => {
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    const text = mountTarget.textContent ?? "";
    expect(text).toContain("Nostr signer");
    expect(text).toContain("never uploaded");
    expect(text).toContain("Wrapped local storage");
  });

  test("prompts replace confirmation when generating over stored key", async () => {
    await seedStoredKey();
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });

    const riskLabel = Array.from(mountTarget.querySelectorAll("label")).find((label) =>
      label.textContent?.includes("anyone with this browser"),
    );
    expect(riskLabel).toBeTruthy();
    await act(async () => {
      riskLabel!.querySelector("input")?.click();
    });

    const generateBtn = Array.from(mountTarget.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Generate"),
    );
    expect(generateBtn).toBeTruthy();
    await act(async () => {
      generateBtn!.click();
    });

    expect(mountTarget.textContent ?? "").toContain("Replace stored local key");
    expect(mountTarget.textContent ?? "").toContain("I have backed up my current key");
  });

  async function flushEffects() {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }

  async function waitForText(
    predicate: (text: string) => boolean,
    timeoutMs = 1000,
  ) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await flushEffects();
      if (predicate(mountTarget.textContent ?? "")) {
        return;
      }
    }
  }

  async function waitForButton(label: string, attempts = 20): Promise<HTMLButtonElement> {
    for (let i = 0; i < attempts; i += 1) {
      const button = Array.from(mountTarget.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes(label),
      ) as HTMLButtonElement | undefined;
      if (button) return button;
      await flushEffects();
    }
    throw new Error(`button not found: ${label}`);
  }

  test("closes forget confirmation when stored key changes in another tab", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();

    const forgetBtn = await waitForButton("Forget local");
    await act(async () => {
      forgetBtn.click();
    });
    expect(mountTarget.textContent ?? "").toContain("Yes, forget key");

    await writeLocalNostrKeyRecord(accountDriver(), keyB, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(keyA),
    });
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.StorageEvent("storage", {
          key: scopedStorageKey(LOCAL_NOSTR_KEY_STORAGE_KEY, TEST_USER_ID),
        }),
      );
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").not.toContain("Yes, forget key");
    expect(mountTarget.textContent ?? "").toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });

  test("closes replace confirmation when stored key changes in another tab", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();

    const riskLabel = Array.from(mountTarget.querySelectorAll("label")).find((label) =>
      label.textContent?.includes("anyone with this browser"),
    );
    await act(async () => {
      riskLabel!.querySelector("input")?.click();
    });
    const generateBtn = Array.from(mountTarget.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Generate"),
    );
    await act(async () => {
      generateBtn!.click();
    });
    expect(mountTarget.textContent ?? "").toContain("Replace stored local key");

    await writeLocalNostrKeyRecord(accountDriver(), keyB, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(keyA),
    });
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.StorageEvent("storage", {
          key: scopedStorageKey(LOCAL_NOSTR_KEY_STORAGE_KEY, TEST_USER_ID),
        }),
      );
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").not.toContain("Replace and generate");
    expect(mountTarget.textContent ?? "").toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });

  async function waitForLocalSigner(timeoutMs = 1000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await flushEffects();
      if (getNostrSigner()?.kind === "local-key") {
        return;
      }
    }
    throw new Error("local signer did not connect");
  }

  async function remount() {
    act(() => root.unmount());
    mountTarget.remove();
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();
  }

  test("remount drops cached local signer when another tab replaced the stored key", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    // Local-key unwrap is async (device-key IDB + AES-GCM). One macrotask is not
    // enough on a loaded CI runner; wait for the connected signer before asserting.
    await waitForLocalSigner();
    await waitForText((text) => text.includes(npubEncode(getPublicKey(keyA))));
    expect(mountTarget.textContent ?? "").toContain(npubEncode(getPublicKey(keyA)));
    const staleSigner = getNostrSigner();
    expect(staleSigner?.kind).toBe("local-key");

    // User leaves settings; storage listener is gone while unmounted.
    act(() => root.unmount());
    dom.window.localStorage.clear();
    await writeLocalNostrKeyRecord(accountDriver(), keyB, true);
    await remount();
    const expectedNpub = npubEncode(getPublicKey(keyB));
    await waitForText((text) => text.includes(expectedNpub));

    const text = mountTarget.textContent ?? "";
    expect(text).toContain(expectedNpub);
    expect(text).not.toContain(npubEncode(getPublicKey(keyA)));
    expect(text).toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
    expect(getNostrSigner()).not.toBe(staleSigner);
    expect(await getNostrSigner()?.getPublicKey()).toBe(getPublicKey(keyB));
  });

  test("remount disconnects cached local signer when another tab forgot the stored key", async () => {
    const keyA = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await waitForLocalSigner();
    expect(getNostrSigner()?.kind).toBe("local-key");

    act(() => root.unmount());
    dom.window.localStorage.clear();
    await remount();
    await waitForText(
      (text) =>
        text.includes("No signer connected") &&
        text.includes(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE),
    );

    const text = mountTarget.textContent ?? "";
    expect(text).toContain("No signer connected");
    expect(text).not.toContain(npubEncode(getPublicKey(keyA)));
    expect(text).toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
    expect(getNostrSigner()).toBeNull();
  });

  test("remount keeps cached local signer when storage still matches", async () => {
    const keyA = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await waitForLocalSigner();
    const cached = getNostrSigner();

    act(() => root.unmount());
    await remount();

    expect(getNostrSigner()).toBe(cached);
    expect(mountTarget.textContent ?? "").not.toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });

  test("window focus reconciles a signer whose stored key was replaced without a storage event", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();

    dom.window.localStorage.clear();
    await writeLocalNostrKeyRecord(accountDriver(), keyB, true);
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
    });
    await flushEffects();
    const expectedNpub = npubEncode(getPublicKey(keyB));
    await waitForText((text) => text.includes(expectedNpub));

    const text = mountTarget.textContent ?? "";
    expect(text).toContain(expectedNpub);
    expect(text).toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });

  test("sign link challenge refuses a key replaced in storage and never posts the link", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    await writeLocalNostrKeyRecord(accountDriver(), keyA, true);
    const fetchMock = mock(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/challenge")) {
        return new Response(
          JSON.stringify({
            eventTemplate: { kind: 22242, created_at: 1, tags: [], content: "challenge" },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ linked: false }), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();

    // Replaced while no event/focus/visibility reconciliation has run yet.
    dom.window.localStorage.clear();
    await writeLocalNostrKeyRecord(accountDriver(), keyB, true);

    const linkBtn = Array.from(mountTarget.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Sign link challenge"),
    );
    expect(linkBtn).toBeTruthy();
    await act(async () => {
      linkBtn!.click();
    });
    await flushEffects();

    const calledUrls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(calledUrls.some((url) => url.endsWith("/api/identity/nostr/link"))).toBe(false);
    expect(mountTarget.textContent ?? "").toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });
});
