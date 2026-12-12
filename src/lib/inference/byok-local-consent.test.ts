/**
 * Item 5: local/accountless BYOK chat must reject requests lacking explicit
 * user consent and succeed when consent headers are provided.
 */
import { describe, expect, test } from "bun:test";
import {
  buildExplicitProviderConsentHeaders,
  parseExplicitProviderConsentHeaders,
} from "./credentials/headers";
import {
  InferenceResolveError,
  resolveInferenceForUser,
} from "./resolve";
import { InMemoryInferencePreferencesStorage } from "./preferences/memory-storage";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";

function stubRegistry(): InferenceProviderRegistry {
  const openai: InferenceProvider = {
    id: "openai",
    displayName: "OpenAI",
    privacyClass: "remote-standard",
    capabilities: { tools: true, streaming: true },
    isAvailable: () => true,
    getProviderPrivacy: () => ({
      noteContentLeavesDevice: true,
      retention: "unknown",
      transportSummary: "test",
    }),
    getDefaultModelId: () => "gpt-4o-mini",
    listModels: async () => [],
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
  return {
    getDefaultProviderId: () => "openai",
    listProviders: () => [openai],
    listAvailableProviders: () => [openai],
    getProvider: (id?: string) => {
      if (!id || id === "openai") return openai;
      throw new Error(`unknown ${id}`);
    },
  };
}

describe("local BYOK explicit consent (Item 5)", () => {
  test("parseExplicitProviderConsentHeaders round-trips", () => {
    const headers = buildExplicitProviderConsentHeaders(
      "openai",
      "2026-12-12T00:00:00.000Z",
    );
    expect(parseExplicitProviderConsentHeaders(headers)).toEqual({
      openai: "2026-12-12T00:00:00.000Z",
    });
    expect(parseExplicitProviderConsentHeaders({})).toBeNull();
  });

  test("resolve rejects BYOK without consent and accepts explicit consent", async () => {
    const prefs = new InMemoryInferencePreferencesStorage();
    const byok = {
      apiKey: "sk-test",
      providerKind: "openai" as const,
      providerId: "openai",
      modelId: "gpt-4o-mini",
    };

    await expect(
      resolveInferenceForUser("local-guest:chat", stubRegistry(), prefs, {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: byok,
      }),
    ).rejects.toBeInstanceOf(InferenceResolveError);

    const resolved = await resolveInferenceForUser(
      "local-guest:chat",
      stubRegistry(),
      prefs,
      {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: byok,
        explicitProviderConsents: parseExplicitProviderConsentHeaders(
          buildExplicitProviderConsentHeaders(
            "openai",
            new Date().toISOString(),
          ),
        ),
      },
    );
    expect(resolved.providerId).toBe("openai");
    expect(resolved.inferenceMode).toBe("byok");
  });
});
