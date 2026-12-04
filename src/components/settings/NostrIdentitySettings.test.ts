import { describe, expect, test, mock, beforeEach, afterEach, beforeAll } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { Window } from "happy-dom";
import { writeLocalNostrKeyRecord } from "@/lib/nostr/local-key-storage";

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
});