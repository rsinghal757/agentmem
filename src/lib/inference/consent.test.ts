import { describe, expect, test } from "bun:test";
import {
  assertInferenceConsent,
  hasProviderConsent,
  InferenceConsentRequiredError,
  requiresExplicitConsent,
} from "./consent";
import type { InferenceProvider } from "@/types/inference";
import { OPENROUTER_PRIVACY, CHUTES_PRIVACY } from "./privacy-metadata";

function stubProvider(id: string, privacyClass: InferenceProvider["privacyClass"]): InferenceProvider {
  return {
    id,
    displayName: id,
    privacyClass,
    capabilities: { tools: true, streaming: true },
    isAvailable: () => true,
    getProviderPrivacy: () => (id === "chutes" ? CHUTES_PRIVACY : OPENROUTER_PRIVACY),
    getDefaultModelId: () => "model",
    listModels: async () => [],
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
}

describe("inference consent", () => {
  test("hosted default OpenRouter does not require explicit consent", () => {
    const openrouter = stubProvider("openrouter", "remote-standard");
    expect(
      requiresExplicitConsent(openrouter, {
        defaultProviderId: "openrouter",
        providerId: "openrouter",
        localVaultMode: false,
      }),
    ).toBe(false);
    expect(() =>
      assertInferenceConsent(openrouter, {}, {
        defaultProviderId: "openrouter",
        providerId: "openrouter",
        localVaultMode: false,
      }),
    ).not.toThrow();
  });

  test("switching to Chutes requires consent", () => {
    const chutes = stubProvider("chutes", "remote-attested");
    expect(
      requiresExplicitConsent(chutes, {
        defaultProviderId: "openrouter",
        providerId: "chutes",
        localVaultMode: false,
      }),
    ).toBe(true);
    expect(() =>
      assertInferenceConsent(chutes, {}, {
        defaultProviderId: "openrouter",
        providerId: "chutes",
        localVaultMode: false,
      }),
    ).toThrow(InferenceConsentRequiredError);
  });

  test("local vault mode requires consent even for default provider", () => {
    const openrouter = stubProvider("openrouter", "remote-standard");
    expect(
      requiresExplicitConsent(openrouter, {
        defaultProviderId: "openrouter",
        providerId: "openrouter",
        localVaultMode: true,
      }),
    ).toBe(true);
  });

  test("hasProviderConsent reads stored timestamps", () => {
    expect(hasProviderConsent({ openrouter: "2026-01-01T00:00:00.000Z" }, "openrouter")).toBe(
      true,
    );
  });
});