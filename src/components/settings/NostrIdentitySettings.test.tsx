import { describe, expect, test, mock, beforeEach, afterEach } from "bun:test";
import { Window } from "happy-dom";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { NostrIdentitySettings } from "./NostrIdentitySettings";

const dom = new Window();
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.document;
globals.localStorage = dom.window.localStorage;
globals.crypto = dom.window.crypto;

describe("NostrIdentitySettings", () => {
  let mountTarget: HTMLElement;
  let root: Root;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(mountTarget);
    root = createRoot(mountTarget);
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ linked: false }), { status: 200 }),
    ) as typeof fetch;
  });

  afterEach(() => {
    act(() => root.unmount());
    mountTarget.remove();
    globalThis.fetch = originalFetch;
  });

  test("renders signer panel and local key warning", async () => {
    await act(async () => {
      root.render(<NostrIdentitySettings />);
    });
    const text = mountTarget.textContent ?? "";
    expect(text).toContain("Nostr signer");
    expect(text).toContain("never uploaded");
    expect(text).toContain("Generate local key");
  });
});