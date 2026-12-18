import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import type { InferenceCredentialMode } from "@/types/inference-credentials";
import type { InferenceGatePayload } from "./chat-consent";

export const INFERENCE_SIGN_IN_REQUIRED_ERROR = "SIGN_IN_REQUIRED" as const;

export type SignInRequiredReason =
  | "hosted_inference"
  | "hosted_vault"
  | "hosted_chat";

const MESSAGES: Record<SignInRequiredReason, string> = {
  hosted_inference:
    "Sign in to use hosted platform inference. Guests can use bring-your-own-key (BYOK) on this device, or sign in for platform-hosted models.",
  hosted_vault:
    "Sign in to use the hosted vault. Your local notes stay on this device.",
  hosted_chat:
    "Sign in to use this AI action. Local guest mode cannot authorize the hosted endpoint.",
};

export type SignInRequiredInferenceGate = InferenceGatePayload & {
  error: typeof INFERENCE_SIGN_IN_REQUIRED_ERROR;
  reason: SignInRequiredReason;
};

export function signInRequiredInferenceGate(
  reason: SignInRequiredReason = "hosted_inference",
): SignInRequiredInferenceGate {
  return {
    error: INFERENCE_SIGN_IN_REQUIRED_ERROR,
    reason,
    message: MESSAGES[reason],
    // Landing / header Sign in — not inference settings.
    settingsUrl: "/",
  };
}

export function isSignInRequiredInferenceGate(
  gate: InferenceGatePayload | null | undefined,
): gate is SignInRequiredInferenceGate {
  return (
    !!gate &&
    (gate as SignInRequiredInferenceGate).error === INFERENCE_SIGN_IN_REQUIRED_ERROR
  );
}

/**
 * Hosted platform inference (no BYOK) cannot authorize when Clerk is configured
 * and the user is signed out — show a sign-in gate instead of probing /api/chat
 * or /api/inference/status (those return 401 without a Clerk session).
 *
 * Keyless / accountless builds must NOT gate: `AccountlessIdentityProvider`
 * accepts `local-guest:` headers and hosted inference still works (#123 hint).
 */
export function shouldGateHostedInferenceForSignIn(input: {
  userId?: string | null;
  isSignedIn?: boolean;
  inferenceMode?: InferenceCredentialMode;
  byokConfigured?: boolean;
}): boolean {
  if (input.inferenceMode === "byok" && input.byokConfigured) {
    return false;
  }
  if (input.inferenceMode != null && input.inferenceMode !== "hosted") {
    return false;
  }
  if (input.isSignedIn === true) {
    return false;
  }
  // Only when Clerk publishable key is present (signed-out already handled above).
  // A bare local-guest id must never gate in keyless mode.
  return isClerkPublishableKeyConfigured();
}

/**
 * Map /api/inference/status 401 to a sign-in gate only when Clerk is configured.
 * In keyless mode a 401 means something else is wrong (keep unavailable).
 */
export function shouldMapStatus401ToSignInGate(input: {
  userId?: string | null;
  isSignedIn?: boolean;
}): boolean {
  if (!isClerkPublishableKeyConfigured()) {
    return false;
  }
  if (input.isSignedIn === true) {
    return false;
  }
  return true;
}
