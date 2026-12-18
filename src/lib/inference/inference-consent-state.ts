import {
  inferenceGateFromStatusPayload,
  type InferenceGatePayload,
} from "./chat-consent";
import {
  shouldGateHostedInferenceForSignIn,
  shouldMapStatus401ToSignInGate,
  signInRequiredInferenceGate,
} from "./sign-in-required-gate";
import type { InferenceCredentialMode } from "@/types/inference-credentials";

export const INFERENCE_CONSENT_CHANGED_EVENT =
  "agentmem:inference-consent-changed";

export const INFERENCE_GATE_CHECKING_MESSAGE =
  "Checking whether remote inference is allowed…";

export const INFERENCE_GATE_UNAVAILABLE_MESSAGE =
  "Could not verify inference consent. Check your connection and try again.";

export type InferenceConsentState =
  | { status: "checking" }
  | { status: "allowed"; inferenceMode: InferenceCredentialMode }
  | {
      status: "blocked";
      gate: InferenceGatePayload;
      inferenceMode?: InferenceCredentialMode;
    }
  | { status: "unavailable"; gate: InferenceGatePayload };

export function createCheckingInferenceConsentState(): InferenceConsentState {
  return { status: "checking" };
}

export function createUnavailableInferenceConsentState(): InferenceConsentState {
  return {
    status: "unavailable",
    gate: {
      message: INFERENCE_GATE_UNAVAILABLE_MESSAGE,
      settingsUrl: "/settings/inference",
    },
  };
}

/** True only after `/api/inference/status` resolved as allowed. */
export function isInferenceConsentAllowed(
  state: InferenceConsentState,
): boolean {
  return state.status === "allowed";
}

/**
 * Convert consent state into the legacy null|gate shape used by prepare-chat-send
 * and consent-guarded fetch. Checking / unavailable / blocked all yield a gate
 * so outbound inference stays fail-closed.
 */
export function outboundGateFromConsentState(
  state: InferenceConsentState,
): InferenceGatePayload | null {
  if (state.status === "allowed") {
    return null;
  }
  if (state.status === "checking") {
    return {
      message: INFERENCE_GATE_CHECKING_MESSAGE,
      settingsUrl: "/settings/inference",
    };
  }
  return state.gate;
}

/** UI payload for blocked / unavailable; null while checking or allowed. */
export function inferenceConsentPromptGate(
  state: InferenceConsentState,
): InferenceGatePayload | null {
  if (state.status === "blocked" || state.status === "unavailable") {
    return state.gate;
  }
  return null;
}

export function notifyInferenceConsentChanged(userId?: string | null): void {
  if (typeof globalThis.dispatchEvent !== "function") {
    return;
  }
  globalThis.dispatchEvent(
    new CustomEvent(INFERENCE_CONSENT_CHANGED_EVENT, {
      detail: { userId: userId ?? null },
    }),
  );
}

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type FetchInferenceConsentOptions = {
  inferenceMode?: InferenceCredentialMode;
  byokConfigured?: boolean;
  providerId?: string;
  modelId?: string;
  /** Active account id (local-guest or Clerk). Used for sign-in gating. */
  userId?: string | null;
  /** Strict Clerk signed-in flag when available. */
  isSignedIn?: boolean;
};

export async function fetchInferenceConsentState(
  vaultMode: string,
  fetchImpl: FetchLike = fetch,
  options?: FetchInferenceConsentOptions,
): Promise<InferenceConsentState> {
  try {
    if (
      shouldGateHostedInferenceForSignIn({
        userId: options?.userId,
        isSignedIn: options?.isSignedIn,
        inferenceMode: options?.inferenceMode ?? "hosted",
        byokConfigured: options?.byokConfigured,
      })
    ) {
      return {
        status: "blocked",
        inferenceMode: "hosted",
        gate: signInRequiredInferenceGate("hosted_inference"),
      };
    }

    const params = new URLSearchParams({ vaultMode });
    if (options?.inferenceMode) {
      params.set("inferenceMode", options.inferenceMode);
    }
    if (options?.byokConfigured != null) {
      params.set("byokConfigured", options.byokConfigured ? "1" : "0");
    }
    if (options?.providerId) {
      params.set("providerId", options.providerId);
    }
    if (options?.modelId) {
      params.set("modelId", options.modelId);
    }
    const response = await fetchImpl(`/api/inference/status?${params}`);
    if (!response.ok) {
      // Clerk-configured signed-out sessions get a clear sign-in gate instead of
      // a raw 401. Keyless local-guest 401s stay unavailable (auth is different).
      if (
        response.status === 401 &&
        shouldMapStatus401ToSignInGate({
          userId: options?.userId,
          isSignedIn: options?.isSignedIn,
        })
      ) {
        return {
          status: "blocked",
          inferenceMode: options?.inferenceMode === "byok" ? "byok" : "hosted",
          gate: signInRequiredInferenceGate(
            options?.inferenceMode === "byok" ? "hosted_chat" : "hosted_inference",
          ),
        };
      }
      return createUnavailableInferenceConsentState();
    }
    const data = (await response.json()) as {
      allowed?: boolean;
      error?: string;
      message?: string;
      settingsUrl?: string;
      maxAgentStepsPerTurn?: number;
      inferenceMode?: InferenceCredentialMode;
      byokConfigured?: boolean;
    };
    const inferenceMode: InferenceCredentialMode =
      data.inferenceMode === "byok" ? "byok" : "hosted";
    if (data.allowed) {
      return { status: "allowed", inferenceMode };
    }
    if (data.error === "BYOK_CREDENTIALS_REQUIRED") {
      return {
        status: "blocked",
        inferenceMode: "byok",
        gate: {
          message:
            data.message ??
            "Add your own API key in inference settings to use bring-your-own-key mode.",
          settingsUrl: data.settingsUrl ?? "/settings/inference",
        },
      };
    }
    const gate = inferenceGateFromStatusPayload(data);
    if (gate) {
      return { status: "blocked", gate, inferenceMode };
    }
    // Non-consent denial or malformed payload — stay fail-closed.
    return createUnavailableInferenceConsentState();
  } catch {
    return createUnavailableInferenceConsentState();
  }
}
