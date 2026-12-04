import { describe, expect, test, mock, beforeEach, afterEach, beforeAll } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { Window } from "happy-dom";
import {
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  writeLocalNostrKeyRecord,
} from "@/lib/nostr/local-key-storage";
import { STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE } from "@/lib/nostr/local-key-confirmation";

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

describe("NostrIdentitySettings", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    dom.window.localStorage.clear();
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ linked: false }), { status: 200 }),
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    act(() => root.unmount());
    mountTarget.remove();
    globalThis.fetch = originalFetch;
  });

  test("renders signer panel and plaintext storage warning", async () => {
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    const text = mountTarget.textContent ?? "";
    expect(text).toContain("Nostr signer");
    expect(text).toContain("never uploaded");
    expect(text).toContain("Plaintext storage");
  });

  test("prompts replace confirmation when generating over stored key", async () => {
    writeLocalNostrKeyRecord(dom.window.localStorage, generateSecretKey(), true);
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

  test("closes forget confirmation when stored key changes in another tab", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    writeLocalNostrKeyRecord(dom.window.localStorage, keyA, true);
    await act(async () => {
      root.render(createElement(NostrIdentitySettings));
    });
    await flushEffects();

    const forgetBtn = Array.from(mountTarget.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Forget local"),
    );
    expect(forgetBtn).toBeTruthy();
    await act(async () => {
      forgetBtn!.click();
    });
    expect(mountTarget.textContent ?? "").toContain("Yes, forget key");

    writeLocalNostrKeyRecord(dom.window.localStorage, keyB, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(keyA),
    });
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.StorageEvent("storage", { key: LOCAL_NOSTR_KEY_STORAGE_KEY }),
      );
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").not.toContain("Yes, forget key");
    expect(mountTarget.textContent ?? "").toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });

  test("closes replace confirmation when stored key changes in another tab", async () => {
    const keyA = generateSecretKey();
    const keyB = generateSecretKey();
    writeLocalNostrKeyRecord(dom.window.localStorage, keyA, true);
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

    writeLocalNostrKeyRecord(dom.window.localStorage, keyB, true, {
      replaceExisting: true,
      expectedExistingPubkey: getPublicKey(keyA),
    });
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.StorageEvent("storage", { key: LOCAL_NOSTR_KEY_STORAGE_KEY }),
      );
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").not.toContain("Replace and generate");
    expect(mountTarget.textContent ?? "").toContain(STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE);
  });
});