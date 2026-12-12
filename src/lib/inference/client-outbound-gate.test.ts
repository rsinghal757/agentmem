import { describe, expect, test } from "bun:test";
import {
  assertOutboundInferenceAllowed,
  ClientOutboundConsentRequiredError,
  createConsentGuardedFetch,
  isHostedChatInferenceUrl,
  isHostedChatPersistenceUrl,
  isOutboundInferenceAllowed,
} from "./client-outbound-gate";

const GATE = {
  message: "Need consent",
  settingsUrl: "/settings/inference",
};

describe("client outbound consent gate", () => {
  test("blocks when consent gate is active", () => {
    expect(isOutboundInferenceAllowed(GATE)).toBe(false);
    expect(isOutboundInferenceAllowed(null)).toBe(true);
    expect(() => assertOutboundInferenceAllowed(GATE)).toThrow(
      ClientOutboundConsentRequiredError,
    );
  });

  test("identifies hosted chat inference vs persistence URLs", () => {
    expect(isHostedChatInferenceUrl("/api/chat")).toBe(true);
    expect(isHostedChatInferenceUrl("http://localhost/api/chat")).toBe(true);
    expect(isHostedChatInferenceUrl("/api/chat/threads")).toBe(false);
    expect(isHostedChatPersistenceUrl("/api/chat/threads")).toBe(true);
    expect(isHostedChatPersistenceUrl("/api/chat/history?threadId=a")).toBe(
      true,
    );
    expect(isHostedChatPersistenceUrl("/api/chat")).toBe(false);
  });

  test("consent-guarded fetch never dispatches /api/chat when gated", async () => {
    let dispatched = 0;
    const guarded = createConsentGuardedFetch({
      getInferenceGate: () => GATE,
      fetchImpl: (async () => {
        dispatched += 1;
        return new Response("ok");
      }) as unknown as typeof fetch,
    });

    const response = await guarded("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        localVaultContext: "SECRET_CORE",
      }),
    });

    expect(dispatched).toBe(0);
    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe("CONSENT_REQUIRED");
  });

  test("consent-guarded fetch allows non-inference URLs while gated", async () => {
    let dispatched = 0;
    const guarded = createConsentGuardedFetch({
      getInferenceGate: () => GATE,
      fetchImpl: (async () => {
        dispatched += 1;
        return new Response("ok");
      }) as unknown as typeof fetch,
    });

    await guarded("/api/inference/status?vaultMode=local");
    expect(dispatched).toBe(1);
  });
});
