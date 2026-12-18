/**
 * REPRO (a02019b): guest hosted provider/model live only in client-storage, so
 * resolveInferenceForUser sees null stored prefs and falls back to the registry
 * default — ignoring the guest's on-device choice. Chat must accept a validated
 * hosted selection hint (plus consent headers) without bypassing assertConsentOrThrow.
 *
 * These assertions must FAIL on a02019b before the hint is wired.
 */
import { describe, expect, test } from "bun:test";
import { InferenceResolveError, resolveInferenceForUser } from "./resolve";
import { InMemoryInferencePreferencesStorage } from "./preferences/memory-storage";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";
import { OPENROUTER_PRIVACY, CHUTES_PRIVACY } from "./privacy-metadata";
import {
  buildClientByokChatHeaders,
  setClientInferenceMode,
} from "./credentials/client";
import {
  buildHostedSelectionHintHeaders,
  parseHostedSelectionHintHeaders,
  parseExplicitProviderConsentHeaders,
} from "./credentials/headers";
import { writeClientInferencePreferences } from "./preferences/client-storage";
import { recordClientProviderConsent } from "./credentials/client-consents";
import {
  bindAccountScope,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";

function makeProvider(
  id: string,
  privacyClass: InferenceProvider["privacyClass"],
  available: boolean,
  models: string[],
): InferenceProvider {
  return {
    id,
    displayName: id,
    privacyClass,
    capabilities: { tools: true, streaming: true },
    isAvailable: () => available,
    getProviderPrivacy: () =>
      id === "chutes" ? CHUTES_PRIVACY : OPENROUTER_PRIVACY,
    getDefaultModelId: () => models[0] ?? `${id}/default`,
    listModels: async () =>
      models.map((modelId) => ({
        id: modelId,
        name: modelId,
        tools: true,
        confidentialCompute: false,
      })),
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
}

class TestRegistry implements InferenceProviderRegistry {
  constructor(private readonly providers: InferenceProvider[]) {}

  getDefaultProviderId(): string {
    return "openrouter";
  }

  listProviders(): InferenceProvider[] {
    return this.providers;
  }

  listAvailableProviders(): InferenceProvider[] {
    return this.providers.filter((p) => p.isAvailable());
  }

  getProvider(providerId?: string): InferenceProvider {
    const id = providerId ?? this.getDefaultProviderId();
    const provider = this.providers.find((p) => p.id === id);
    if (!provider) {
      throw new Error("unknown");
    }
    return provider;
  }
}

const registry = () =>
  new TestRegistry([
    makeProvider("openrouter", "remote-standard", true, [
      "openrouter/default",
      "openrouter/custom-model",
    ]),
    makeProvider("chutes", "remote-attested", true, [
      "chutes/default",
      "Qwen/Qwen3.8-27B-TEE",
    ]),
  ]);

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("guest hosted selection hint (a02019b regression)", () => {
  test("guest with on-device non-default hosted provider/model resolves via hint", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    const resolved = await resolveInferenceForUser(
      "local-guest:hosted-hint",
      registry(),
      storage,
      {
        localVaultMode: false,
        inferenceMode: "hosted",
        hostedSelectionHint: {
          providerId: "chutes",
          modelId: "Qwen/Qwen3.8-27B-TEE",
        },
        explicitProviderConsents: { chutes: new Date().toISOString() },
      },
    );

    expect(resolved.inferenceMode).toBe("hosted");
    expect(resolved.providerId).toBe("chutes");
    expect(resolved.modelId).toBe("Qwen/Qwen3.8-27B-TEE");
  });

  test("unknown provider or model in the hint is ignored", async () => {
    const storage = new InMemoryInferencePreferencesStorage();

    const unknownProvider = await resolveInferenceForUser(
      "local-guest:bad-provider",
      registry(),
      storage,
      {
        localVaultMode: false,
        inferenceMode: "hosted",
        hostedSelectionHint: {
          providerId: "not-a-real-provider",
          modelId: "whatever",
        },
      },
    );
    expect(unknownProvider.providerId).toBe("openrouter");
    expect(unknownProvider.modelId).toBe("openrouter/default");

    const unknownModel = await resolveInferenceForUser(
      "local-guest:bad-model",
      registry(),
      storage,
      {
        localVaultMode: false,
        inferenceMode: "hosted",
        hostedSelectionHint: {
          providerId: "chutes",
          modelId: "not-in-catalogue",
        },
        explicitProviderConsents: { chutes: new Date().toISOString() },
      },
    );
    expect(unknownModel.providerId).toBe("chutes");
    expect(unknownModel.modelId).toBe("chutes/default");
  });

  test("missing consent for the hinted provider still throws", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser("local-guest:no-consent", registry(), storage, {
        localVaultMode: false,
        inferenceMode: "hosted",
        hostedSelectionHint: {
          providerId: "chutes",
          modelId: "Qwen/Qwen3.8-27B-TEE",
        },
      }),
    ).rejects.toMatchObject({
      code: "CONSENT_REQUIRED",
      providerId: "chutes",
    } satisfies Partial<InferenceResolveError>);
  });

  test("stored server preferences keep priority over the hint", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user_hosted", {
      providerId: "openrouter",
      modelId: "openrouter/custom-model",
      providerConsents: {},
    });

    const resolved = await resolveInferenceForUser(
      "user_hosted",
      registry(),
      storage,
      {
        localVaultMode: false,
        inferenceMode: "hosted",
        hostedSelectionHint: {
          providerId: "chutes",
          modelId: "Qwen/Qwen3.8-27B-TEE",
        },
        explicitProviderConsents: { chutes: new Date().toISOString() },
      },
    );

    expect(resolved.providerId).toBe("openrouter");
    expect(resolved.modelId).toBe("openrouter/custom-model");
  });

  test("buildClientByokChatHeaders attaches hosted selection + consent for guests", async () => {
    ensureAccountRuntimeTeardownRegistered();
    await resetAccountScopeForTests();
    const ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    const guestId = "local-guest:header-hint";
    await bindAccountScope({ userId: guestId });

    setClientInferenceMode("hosted", guestId);
    writeClientInferencePreferences(guestId, {
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
    });
    const consentedAt = recordClientProviderConsent("chutes", guestId);

    const headers = await buildClientByokChatHeaders(guestId);
    const hint = parseHostedSelectionHintHeaders(headers);
    const consents = parseExplicitProviderConsentHeaders(headers);

    expect(headers["x-agentmem-inference-mode"]).toBe("hosted");
    expect(hint).toEqual({
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
    });
    expect(consents).toEqual({ chutes: consentedAt });

    // Round-trip helper used by /api/chat
    expect(parseHostedSelectionHintHeaders(buildHostedSelectionHintHeaders(hint!))).toEqual(
      hint,
    );

    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });
});
