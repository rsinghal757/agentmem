import { describe, expect, test, mock, beforeEach, afterEach, beforeAll } from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
});

mock.module("@clerk/nextjs", () => ({
  SignedIn: ({ children }: { children: unknown }) => children,
  SignedOut: () => null,
  // Keep a usable auth surface so later files that still import from
  // `@clerk/nextjs` are not left with a stub missing named exports.
  useAuth: () => ({
    userId: null,
    isSignedIn: false,
    isLoaded: true,
  }),
  useUser: () => ({ user: null, isLoaded: true }),
}));

mock.module("@/components/workspace/VaultModeProvider", () => ({
  useVaultMode: () => ({
    mode: "local",
    setMode: async () => {},
    userId: "user-1",
    vaultCacheKey: "local:user-1:lk0",
    vaultLockEpoch: 0,
  }),
}));

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let OnboardingDialog: typeof import("./OnboardingDialog").OnboardingDialog;

beforeAll(async () => {
  const [reactDom, react, dialog] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./OnboardingDialog"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  OnboardingDialog = dialog.OnboardingDialog;
});

describe("OnboardingDialog", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;

  beforeEach(() => {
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

  test("renders welcome step when open", async () => {
    await act(async () => {
      root.render(
        createElement(OnboardingDialog, {
          open: true,
          initialStepIndex: 0,
          initialChoices: {},
          onClose: () => {},
        }),
      );
    });
    expect(mountTarget.textContent).toContain("Welcome");
    expect(mountTarget.textContent).toContain("Skip for now");
  });

  test("renders nothing when closed", async () => {
    await act(async () => {
      root.render(
        createElement(OnboardingDialog, {
          open: false,
          initialStepIndex: 0,
          initialChoices: {},
          onClose: () => {},
        }),
      );
    });
    expect(mountTarget.textContent).toBe("");
  });
});