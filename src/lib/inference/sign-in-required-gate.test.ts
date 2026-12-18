/**
 * Item 3: Sign-in-required AI actions must show a clear gate and make no
 * request to gated endpoints for Clerk-configured signed-out guests.
 *
 * FAIL on d6902fc: fetchInferenceConsentState still hits /api/inference/status
 * for guests on hosted inference and maps 401 to a generic unavailable error.
 * Already-working: hosted vault mode switch already alerts for sign-in.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  fetchInferenceConsentState,
  type InferenceConsentState,
} from "@/lib/inference/inference-consent-state";
import {
  INFERENCE_SIGN_IN_REQUIRED_ERROR,
  isSignInRequiredInferenceGate,
  shouldGateHostedInferenceForSignIn,
  signInRequiredInferenceGate,
} from "@/lib/inference/sign-in-required-gate";

describe("sign-in-required AI gate (Item 3)", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

  afterEach(() => {
    if (previousPublishable !== undefined) {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
    } else {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    }
  });

  test("hosted inference without BYOK is gated only when Clerk is configured + signed out", () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3";
    expect(
      shouldGateHostedInferenceForSignIn({
        userId: "local-guest:abc",
        isSignedIn: false,
        inferenceMode: "hosted",
        byokConfigured: false,
      }),
    ).toBe(true);
    expect(
      shouldGateHostedInferenceForSignIn({
        userId: "local-guest:abc",
        isSignedIn: false,
        inferenceMode: "byok",
        byokConfigured: true,
      }),
    ).toBe(false);
    expect(
      shouldGateHostedInferenceForSignIn({
        userId: "user_clerk",
        isSignedIn: true,
        inferenceMode: "hosted",
        byokConfigured: false,
      }),
    ).toBe(false);

    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    expect(
      shouldGateHostedInferenceForSignIn({
        userId: "local-guest:abc",
        isSignedIn: false,
        inferenceMode: "hosted",
        byokConfigured: false,
      }),
    ).toBe(false);
  });

  test("sign-in gate payload is distinguishable from consent/unavailable", () => {
    const gate = signInRequiredInferenceGate("hosted_inference");
    expect(gate.error).toBe(INFERENCE_SIGN_IN_REQUIRED_ERROR);
    expect(isSignInRequiredInferenceGate(gate)).toBe(true);
    expect(gate.message).toMatch(/sign in/i);
    expect(isSignInRequiredInferenceGate({
      message: "Need consent",
      settingsUrl: "/settings/inference",
    })).toBe(false);
  });

  test("FAIL-on-d6902fc: guest hosted inference never calls /api/inference/status", async () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3";
    const calls: string[] = [];
    const state = await fetchInferenceConsentState(
      "local",
      async (input) => {
        calls.push(String(input));
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      },
      {
        inferenceMode: "hosted",
        byokConfigured: false,
        userId: "local-guest:gate-test",
        isSignedIn: false,
      },
    );

    expect(calls, `status must not be probed: ${calls.join(", ")}`).toEqual([]);
    expect(state.status).toBe("blocked");
    if (state.status === "blocked") {
      expect(isSignInRequiredInferenceGate(state.gate)).toBe(true);
      expect(state.gate.message).toMatch(/sign in/i);
    }
  });

  test("already-working: signed-in hosted inference still probes status (unchanged)", async () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3";
    const calls: string[] = [];
    const state: InferenceConsentState = await fetchInferenceConsentState(
      "local",
      async (input) => {
        calls.push(String(input));
        return new Response(
          JSON.stringify({ allowed: true, inferenceMode: "hosted" }),
          { status: 200 },
        );
      },
      {
        inferenceMode: "hosted",
        byokConfigured: false,
        userId: "user_signed_in",
        isSignedIn: true,
      },
    );
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("/api/inference/status");
    expect(state).toEqual({ status: "allowed", inferenceMode: "hosted" });
  });

  test("FAIL-on-dc79e20: keyless local-guest hosted inference still probes status (no sign-in gate)", async () => {
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    const calls: string[] = [];
    const state = await fetchInferenceConsentState(
      "local",
      async (input) => {
        calls.push(String(input));
        return new Response(
          JSON.stringify({ allowed: true, inferenceMode: "hosted" }),
          { status: 200 },
        );
      },
      {
        inferenceMode: "hosted",
        byokConfigured: false,
        userId: "local-guest:keyless-hosted",
        isSignedIn: false,
      },
    );

    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("/api/inference/status");
    expect(state.status).toBe("allowed");
    if (state.status === "allowed") {
      expect(state.inferenceMode).toBe("hosted");
    }
  });

  test("Clerk signed-out + BYOK: status 401 maps to sign-in gate (not raw unavailable)", async () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_item3";
    const calls: string[] = [];
    const state = await fetchInferenceConsentState(
      "local",
      async (input) => {
        calls.push(String(input));
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      },
      {
        inferenceMode: "byok",
        byokConfigured: true,
        userId: "local-guest:byok-signed-out",
        isSignedIn: false,
      },
    );

    // Pre-gate must not fire for BYOK; status is probed, then 401 → sign-in.
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("/api/inference/status");
    expect(state.status).toBe("blocked");
    if (state.status === "blocked") {
      expect(isSignInRequiredInferenceGate(state.gate)).toBe(true);
      expect(state.gate.message).toMatch(/sign in/i);
    }
  });
});

describe("hosted vault sign-in gate (already-working on d6902fc)", () => {
  test("VaultModeProvider source still contains sign-in alert for hosted switch", async () => {
    const src = await Bun.file(
      `${import.meta.dir}/../../components/workspace/VaultModeProvider.tsx`,
    ).text();
    expect(src).toContain(
      "Sign in to use the hosted vault. Your local notes stay on this device.",
    );
    expect(src).toContain("isSignedIn !== true");
  });
});
