/**
 * REPRO / regression: inference consent gate must start fail-closed and refresh
 * after consent is granted without remounting AgentDock.
 */
import { describe, expect, test } from "bun:test";
import {
  createCheckingInferenceConsentState,
  createUnavailableInferenceConsentState,
  fetchInferenceConsentState,
  INFERENCE_CONSENT_CHANGED_EVENT,
  isInferenceConsentAllowed,
  notifyInferenceConsentChanged,
  outboundGateFromConsentState,
} from "./inference-consent-state";
import { isOutboundInferenceAllowed } from "./client-outbound-gate";

describe("inference consent fail-closed + refresh (#81 follow-up)", () => {
  test("REPRO: null gate is treated as allowed (legacy fail-open)", () => {
    // Document legacy semantics used by prepare-chat-send / guarded fetch.
    expect(isOutboundInferenceAllowed(null)).toBe(true);
  });

  test("regression: checking / unavailable states are fail-closed", () => {
    expect(isInferenceConsentAllowed(createCheckingInferenceConsentState())).toBe(
      false,
    );
    expect(
      isInferenceConsentAllowed(createUnavailableInferenceConsentState()),
    ).toBe(false);
    expect(
      isOutboundInferenceAllowed(
        outboundGateFromConsentState(createCheckingInferenceConsentState()),
      ),
    ).toBe(false);
    expect(
      isOutboundInferenceAllowed(
        outboundGateFromConsentState(createUnavailableInferenceConsentState()),
      ),
    ).toBe(false);
  });

  test("regression: fetch failure stays unavailable (fail-closed)", async () => {
    const state = await fetchInferenceConsentState("local", async () => {
      throw new Error("network down");
    });
    expect(state.status).toBe("unavailable");
    expect(isInferenceConsentAllowed(state)).toBe(false);
  });

  test("regression: status allowed resolves to allowed", async () => {
    const state = await fetchInferenceConsentState("local", async () =>
      new Response(JSON.stringify({ allowed: true, inferenceMode: "hosted" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(state.status).toBe("allowed");
    expect(isInferenceConsentAllowed(state)).toBe(true);
    expect(outboundGateFromConsentState(state)).toBeNull();
    if (state.status === "allowed") {
      expect(state.inferenceMode).toBe("hosted");
    }
  });

  test("regression: CONSENT_REQUIRED resolves to blocked", async () => {
    const state = await fetchInferenceConsentState("local", async () =>
      new Response(
        JSON.stringify({
          allowed: false,
          error: "CONSENT_REQUIRED",
          message: "Need consent",
          settingsUrl: "/settings/inference",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    expect(state.status).toBe("blocked");
    if (state.status === "blocked") {
      expect(state.gate.message).toBe("Need consent");
    }
  });

  test("regression: consent-changed event can be dispatched for dock refresh", () => {
    const events: Event[] = [];
    const handler = (event: Event) => events.push(event);
    globalThis.addEventListener(INFERENCE_CONSENT_CHANGED_EVENT, handler);
    try {
      notifyInferenceConsentChanged("user-a");
      expect(events).toHaveLength(1);
      expect((events[0] as CustomEvent).detail).toEqual({ userId: "user-a" });
    } finally {
      globalThis.removeEventListener(INFERENCE_CONSENT_CHANGED_EVENT, handler);
    }
  });
});
