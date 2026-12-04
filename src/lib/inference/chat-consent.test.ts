import { describe, expect, test } from "bun:test";
import {
  inferenceGateFromResponse,
  inferenceGateFromStatusPayload,
} from "./chat-consent";

describe("inference consent UI payloads", () => {
  test("inferenceGateFromResponse maps chat 403 JSON", async () => {
    const response = new Response(
      JSON.stringify({
        error: "CONSENT_REQUIRED",
        message: "Need consent",
        settingsUrl: "/settings/inference",
      }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );
    const gate = await inferenceGateFromResponse(response);
    expect(gate).toEqual({
      message: "Need consent",
      settingsUrl: "/settings/inference",
    });
  });

  test("inferenceGateFromStatusPayload ignores allowed status", () => {
    expect(inferenceGateFromStatusPayload({ allowed: true })).toBeNull();
    expect(
      inferenceGateFromStatusPayload({
        allowed: false,
        error: "CONSENT_REQUIRED",
        message: "Consent please",
      })?.message,
    ).toBe("Consent please");
  });
});