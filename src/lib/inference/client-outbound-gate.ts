import type { InferenceGatePayload } from "./chat-consent";

/**
 * Client-side gate: outbound inference/chat payloads may only be constructed
 * or dispatched when there is no active consent gate.
 */
export function isOutboundInferenceAllowed(
  inferenceGate: InferenceGatePayload | null | undefined,
): boolean {
  return inferenceGate == null;
}

export class ClientOutboundConsentRequiredError extends Error {
  readonly code = "CONSENT_REQUIRED" as const;
  readonly gate: InferenceGatePayload;

  constructor(gate: InferenceGatePayload) {
    super(gate.message);
    this.name = "ClientOutboundConsentRequiredError";
    this.gate = gate;
  }
}

export function assertOutboundInferenceAllowed(
  inferenceGate: InferenceGatePayload | null | undefined,
): void {
  if (isOutboundInferenceAllowed(inferenceGate)) {
    return;
  }
  throw new ClientOutboundConsentRequiredError(inferenceGate!);
}

/** True when the URL targets hosted chat inference (not status/settings probes). */
export function isHostedChatInferenceUrl(url: string | URL | Request): boolean {
  const raw =
    typeof url === "string"
      ? url
      : url instanceof URL
        ? url.href
        : url.url;
  try {
    const parsed = new URL(raw, "http://localhost");
    return parsed.pathname === "/api/chat" || parsed.pathname.endsWith("/api/chat");
  } catch {
    return raw.includes("/api/chat") && !raw.includes("/api/chat/");
  }
}

/** True when the URL targets hosted chat thread/history persistence. */
export function isHostedChatPersistenceUrl(url: string | URL | Request): boolean {
  const raw =
    typeof url === "string"
      ? url
      : url instanceof URL
        ? url.href
        : url.url;
  try {
    const parsed = new URL(raw, "http://localhost");
    return (
      parsed.pathname.startsWith("/api/chat/threads") ||
      parsed.pathname.startsWith("/api/chat/history")
    );
  } catch {
    return (
      raw.includes("/api/chat/threads") || raw.includes("/api/chat/history")
    );
  }
}

/**
 * Defense-in-depth fetch wrapper: never dispatches hosted inference when gated.
 * Must be paired with prepareSend that refuses to attach private vault content first.
 */
export function createConsentGuardedFetch(options: {
  getInferenceGate: () => InferenceGatePayload | null | undefined;
  fetchImpl?: typeof fetch;
}): typeof fetch {
  const fetchImpl = options.fetchImpl ?? fetch;
  return (async (input, init) => {
    if (
      isHostedChatInferenceUrl(input) &&
      !isOutboundInferenceAllowed(options.getInferenceGate())
    ) {
      const gate = options.getInferenceGate();
      return new Response(
        JSON.stringify({
          error: "CONSENT_REQUIRED",
          message:
            gate?.message ??
            "Confirm in inference settings before the agent can send note context to a remote provider.",
          settingsUrl: gate?.settingsUrl ?? "/settings/inference",
        }),
        {
          status: 403,
          headers: { "Content-Type": "application/json" },
          statusText: "Forbidden",
        },
      );
    }
    return fetchImpl(input, init);
  }) as typeof fetch;
}
