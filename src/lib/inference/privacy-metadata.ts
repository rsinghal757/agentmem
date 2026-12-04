import type { ProviderPrivacyMetadata } from "@/types/inference";

/** Static provider privacy copy — only documented facts; retention unknown unless cited. */
export const OPENROUTER_PRIVACY: ProviderPrivacyMetadata = {
  noteContentLeavesDevice: true,
  retention: "unknown",
  transportSummary:
    "HTTPS to OpenRouter; prompts and tool outputs may be forwarded to third-party model hosts per OpenRouter's policies.",
};

export const CHUTES_PRIVACY: ProviderPrivacyMetadata = {
  noteContentLeavesDevice: true,
  retention: "unknown",
  transportSummary:
    "HTTPS to Chutes OpenAI-compatible API at https://llm.chutes.ai/v1. Request bodies are not end-to-end encrypted from this app.",
  teeDisclosure:
    "Some models advertise confidential_compute in the live catalogue (TEE-backed deployment on provider infrastructure). That flag is not cryptographic attestation from this client; verified confidential inference requires separate evidence/DCAP validation per Chutes documentation.",
  confidentialComputeVerified: false,
};

export function modelPrivacyFromProvider(
  providerPrivacy: ProviderPrivacyMetadata,
  confidentialCompute?: boolean,
): {
  noteContentLeavesDevice: boolean;
  confidentialCompute: boolean | "unknown";
  retention: "unknown" | "documented";
} {
  return {
    noteContentLeavesDevice: providerPrivacy.noteContentLeavesDevice,
    confidentialCompute:
      confidentialCompute === undefined ? "unknown" : confidentialCompute,
    retention: providerPrivacy.retention,
  };
}