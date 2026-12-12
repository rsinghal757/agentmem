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

const registry = () =>
  new TestRegistry([
    makeProvider("openrouter", "remote-standard", true),
    makeProvider("chutes", "remote-attested", true),
  ]);

describe("resolveInferenceForUser", () => {
  test("no settings row → hosted default OpenRouter works without stored consent", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    const resolved = await resolveInferenceForUser(
      "user-1",
      registry(),
      storage,
      { localVaultMode: false },
    );
    expect(resolved).toEqual({
      providerId: "openrouter",
      modelId: "openrouter/default",
      inferenceMode: "hosted",
    });
  });

  test("switching to Chutes without consent → blocked", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user-1", {
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
      providerConsents: {},
    });

    await expect(
      resolveInferenceForUser("user-1", registry(), storage, {
        localVaultMode: false,
      }),
    ).rejects.toMatchObject({
      code: "CONSENT_REQUIRED",
    } satisfies Partial<InferenceResolveError>);
  });

  test("switching to Chutes with consent → allowed", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await storage.savePreferences("user-1", {
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
      providerConsents: { chutes: new Date().toISOString() },
    });

    const resolved = await resolveInferenceForUser(
      "user-1",
      registry(),
      storage,
      { localVaultMode: false },
    );
    expect(resolved).toEqual({
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
      inferenceMode: "hosted",
    });
  });

  test("local vault blocks default OpenRouter until consent", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser("user-1", registry(), storage, {
        localVaultMode: true,
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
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
        { localVaultMode: false },
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  test("Item 5: local/accountless BYOK never auto-mints consent without explicit consents", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser("local-guest:x", registry(), storage, {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: {
          providerKind: "openai",
          providerId: "openai",
          modelId: "gpt-4o-mini",
          apiKey: "sk-test",
        },
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });

    const allowed = await resolveInferenceForUser(
      "local-guest:x",
      registry(),
      storage,
      {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: {
          providerKind: "openai",
          providerId: "openai",
          modelId: "gpt-4o-mini",
          apiKey: "sk-test",
        },
        explicitProviderConsents: { openai: new Date().toISOString() },
      },
    );
    expect(allowed.inferenceMode).toBe("byok");
    expect(allowed.providerId).toBe("openai");
  });

  test("P2-3 BYOK mode is distinct from hosted and requires credentials", async () => {
    const storage = new InMemoryInferencePreferencesStorage();
    const unavailableChutes = new TestRegistry([
      makeProvider("openrouter", "remote-standard", true),
      makeProvider("chutes", "remote-attested", false),
    ]);

    const hosted = await resolveInferenceForUser(
      "user-1",
      unavailableChutes,
      storage,
      { localVaultMode: false, inferenceMode: "hosted" },
    );
    expect(hosted.inferenceMode).toBe("hosted");
    expect(hosted.providerId).toBe("openrouter");

    await expect(
      resolveInferenceForUser("user-1", unavailableChutes, storage, {
        localVaultMode: false,
        inferenceMode: "byok",
        byokConfigured: false,
      }),
    ).rejects.toMatchObject({
      code: "BYOK_CREDENTIALS_REQUIRED",
    } satisfies Partial<InferenceResolveError>);

    await storage.savePreferences("user-1", {
      providerId: "chutes",
      modelId: "Qwen/Qwen3.8-27B-TEE",
      providerConsents: { chutes: new Date().toISOString() },
    });

    const byok = await resolveInferenceForUser(
      "user-1",
      unavailableChutes,
      storage,
      {
        localVaultMode: false,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: {
          providerKind: "chutes",
          providerId: "chutes",
          modelId: "Qwen/Qwen3.8-27B-TEE",
          apiKey: "cpk_user",
        },
      },
    );
    expect(byok.inferenceMode).toBe("byok");
    expect(byok.providerId).toBe("chutes");
    expect(byok.byokCredentials?.apiKey).toBe("cpk_user");
  });
});