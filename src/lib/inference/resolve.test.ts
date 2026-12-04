import { describe, expect, test } from "bun:test";
import { resolveInferenceForUser, InferenceResolveError } from "./resolve";
import { InMemoryInferencePreferencesStorage } from "./preferences/memory-storage";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";
import { OPENROUTER_PRIVACY, CHUTES_PRIVACY } from "./privacy-metadata";

function makeProvider(
  id: string,
  privacyClass: InferenceProvider["privacyClass"],
  available: boolean,
): InferenceProvider {
  return {
    id,
    displayName: id,
    privacyClass,
    capabilities: { tools: true, streaming: true },
    isAvailable: () => available,
    getProviderPrivacy: () =>
      id === "chutes" ? CHUTES_PRIVACY : OPENROUTER_PRIVACY,
    getDefaultModelId: () => `${id}/default`,
    listModels: async () => [],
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

describe("resolveInferenceForUser", () => {
  test("uses saved provider and model when consented", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user-1", {
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
      providerConsents: { chutes: new Date().toISOString() },
    });

    const resolved = await resolveInferenceForUser(
      "user-1",
      new TestRegistry([
        makeProvider("openrouter", "remote-standard", true),
        makeProvider("chutes", "remote-attested", true),
      ]),
      storage,
    );

    expect(resolved).toEqual({
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
    });
  });

  test("uses default provider model id when preferences row missing but consented", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user-1", {
      providerId: "openrouter",
      modelId: "",
      providerConsents: { openrouter: new Date().toISOString() },
    });

    const resolved = await resolveInferenceForUser(
      "user-1",
      new TestRegistry([makeProvider("openrouter", "remote-standard", true)]),
      storage,
    );
    expect(resolved.providerId).toBe("openrouter");
    expect(resolved.modelId).toBe("openrouter/default");
  });

  test("blocks when consent missing", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser(
        "user-1",
        new TestRegistry([makeProvider("openrouter", "remote-standard", true)]),
        storage,
      ),
    ).rejects.toMatchObject({
      code: "CONSENT_REQUIRED",
    } satisfies Partial<InferenceResolveError>);
  });

  test("does not fallback when selected provider unavailable", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user-1", {
      providerId: "chutes",
      modelId: "x",
      providerConsents: { chutes: new Date().toISOString() },
    });

    await expect(
      resolveInferenceForUser(
        "user-1",
        new TestRegistry([
          makeProvider("openrouter", "remote-standard", true),
          makeProvider("chutes", "remote-attested", false),
        ]),
        storage,
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});