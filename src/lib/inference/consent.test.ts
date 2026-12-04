import { describe, expect, test } from "bun:test";
import {
  assertProviderConsent,
  hasProviderConsent,
  InferenceConsentRequiredError,
  providerRequiresConsent,
} from "./consent";
import type { InferenceProvider } from "@/types/inference";
import { OPENROUTER_PRIVACY } from "./privacy-metadata";

const remoteProvider: InferenceProvider = {
  id: "openrouter",
  displayName: "OpenRouter",
  privacyClass: "remote-standard",
  capabilities: { tools: true, streaming: true },
  isAvailable: () => true,
  getProviderPrivacy: () => OPENROUTER_PRIVACY,
  getDefaultModelId: () => "model",
  listModels: async () => [],
  createLanguageModel: (): never => {
    throw new Error("n/a");
  },
};

describe("inference consent", () => {
  test("remote providers require consent", () => {
    expect(providerRequiresConsent("remote-standard")).toBe(true);
    expect(providerRequiresConsent("remote-attested")).toBe(true);
    expect(providerRequiresConsent("local")).toBe(false);
  });

  test("assertProviderConsent blocks missing consent", () => {
    expect(() => assertProviderConsent(remoteProvider, {})).toThrow(
      InferenceConsentRequiredError,
    );
    expect(hasProviderConsent({ openrouter: "2026-01-01T00:00:00.000Z" }, "openrouter")).toBe(
      true,
    );
    expect(() =>
      assertProviderConsent(remoteProvider, { openrouter: "2026-01-01T00:00:00.000Z" }),
    ).not.toThrow();
  });
});