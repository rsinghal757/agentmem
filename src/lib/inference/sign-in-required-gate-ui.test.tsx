/**
 * Item 3: Sign-in-required AI actions show the gate UI and make no request to
 * gated endpoints. FAIL on d6902fc without the sign-in gate wiring.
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
import { signInRequiredInferenceGate } from "@/lib/inference/sign-in-required-gate";
import {
  createConsentGuardedFetch,
  isOutboundInferenceAllowed,
} from "@/lib/inference/client-outbound-gate";
import { outboundGateFromConsentState } from "@/lib/inference/inference-consent-state";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocalStorage = globalThis.localStorage;

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

mock.module("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: unknown;
    href: string;
    className?: string;
    "data-testid"?: string;
  }) => createElement("a", { href, ...rest }, children as never),
}));

// Local re-export path — same Clerk SignInButton the header uses, mockable
// without fighting incomplete `@clerk/nextjs` stubs from other suites.
mock.module("@/lib/clerk/clerk-sign-in-button", () => ({
  SignInButton: ({ children }: { children: unknown }) =>
    createElement(
      "div",
      { "data-testid": "clerk-sign-in-button" },
      children as never,
    ),
}));

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let InferenceConsentPrompt: typeof import("@/components/workspace/InferenceConsentPrompt").InferenceConsentPrompt;

const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_sign_in_cta";
  const [reactDom, react, prompt] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("@/components/workspace/InferenceConsentPrompt"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  InferenceConsentPrompt = prompt.InferenceConsentPrompt;
});

afterAll(() => {
  Object.assign(globalThis as object, {
    window: originalWindow,
    document: originalDocument,
    localStorage: originalLocalStorage,
  });
  if (previousPublishable !== undefined) {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
  } else {
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  }
});

describe("sign-in-required gate UI + no gated request", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;

  beforeEach(() => {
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

  test("prompt renders Sign in CTA for SIGN_IN_REQUIRED gate", async () => {
    const gate = signInRequiredInferenceGate("hosted_inference");
    await act(async () => {
      root.render(createElement(InferenceConsentPrompt, { gate }));
    });
    expect(mountTarget.textContent).toMatch(/Sign in required/i);
    expect(mountTarget.textContent).toMatch(/Sign in/i);
    expect(mountTarget.querySelector('[data-testid="sign-in-required-gate"]')).toBeTruthy();
    expect(mountTarget.querySelector('[data-testid="sign-in-required-cta"]')).toBeTruthy();
  });

  test("FAIL-on-c3dc2a6: Sign in CTA is Clerk SignInButton, not a plain / link", async () => {
    const gate = signInRequiredInferenceGate("hosted_inference");
    await act(async () => {
      root.render(createElement(InferenceConsentPrompt, { gate }));
    });

    const cta = mountTarget.querySelector('[data-testid="sign-in-required-cta"]');
    expect(cta).toBeTruthy();
    // On c3dc2a6 the CTA is <Link href="/"> — useless for a signed-out guest
    // still inside WorkspaceShell. Must be Clerk SignInButton (header pattern).
    const plainHomeLink = Boolean(
      mountTarget.querySelector('a[href="/"][data-testid="sign-in-required-cta"]'),
    );
    expect(plainHomeLink).toBe(false);
    const clerkTrigger = mountTarget.querySelector(
      '[data-testid="clerk-sign-in-button"]',
    );
    expect(Boolean(clerkTrigger)).toBe(true);
    expect(Boolean(clerkTrigger && cta && clerkTrigger.contains(cta))).toBe(true);
  });

  test("consent-guarded fetch never hits /api/chat while sign-in gate is active", async () => {
    const gate = signInRequiredInferenceGate("hosted_inference");
    expect(isOutboundInferenceAllowed(gate)).toBe(false);
    expect(
      outboundGateFromConsentState({ status: "blocked", gate }),
    ).toEqual(gate);

    let dispatched = 0;
    const guarded = createConsentGuardedFetch({
      getInferenceGate: () => gate,
      fetchImpl: (async () => {
        dispatched += 1;
        return new Response("ok");
      }) as unknown as typeof fetch,
    });

    const response = await guarded("/api/chat", { method: "POST", body: "{}" });
    expect(dispatched).toBe(0);
    expect(response.status).toBe(403);
  });
});
