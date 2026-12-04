import { describe, expect, test, afterEach } from "bun:test";
import { getInferenceRegistry, setInferenceRegistry } from "./registry";
import { resetChutesModelCache } from "./chutes-provider";

async function withOpenRouterKey(fn: () => void | Promise<void>) {
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-test-openrouter";
  try {
    await fn();
  } finally {
    if (prev === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    } else {
      process.env.OPENROUTER_API_KEY = prev;
    }
  }
}

describe("inference provider registry", () => {
  afterEach(() => {
    setInferenceRegistry(null);
    resetChutesModelCache();
    delete process.env.CHUTES_API_KEY;
  });

  test("defaults to OpenRouter", () => {
    const registry = getInferenceRegistry();
    expect(registry.getDefaultProviderId()).toBe("openrouter");
    expect(registry.getProvider().id).toBe("openrouter");
  });

  test("lists OpenRouter and Chutes providers", () => {
    const ids = getInferenceRegistry()
      .listProviders()
      .map((p) => p.id)
      .sort();
    expect(ids).toEqual(["chutes", "openrouter"]);
  });

  test("OpenRouter exposes default model metadata when configured", async () => {
    await withOpenRouterKey(async () => {
      const provider = getInferenceRegistry().getProvider("openrouter");
      expect(provider.isAvailable()).toBe(true);
      const models = await provider.listModels();
      expect(models.length).toBeGreaterThan(0);
      expect(models[0]?.privacy?.noteContentLeavesDevice).toBe(true);
      expect(provider.capabilities.tools).toBe(true);
      expect(provider.createLanguageModel(models[0]!.id)).toBeDefined();
    });
  });

  test("Chutes is unavailable without API key", async () => {
    delete process.env.CHUTES_API_KEY;
    const provider = getInferenceRegistry().getProvider("chutes");
    expect(provider.privacyClass).toBe("remote-attested");
    expect(provider.isAvailable()).toBe(false);
    expect(await provider.listModels()).toEqual([]);
    expect(() => provider.createLanguageModel("any")).toThrow(/CHUTES_API_KEY/i);
  });

  test("listAvailableProviders filters configured backends", async () => {
    await withOpenRouterKey(() => {
      delete process.env.CHUTES_API_KEY;
      const available = getInferenceRegistry()
        .listAvailableProviders()
        .map((p) => p.id);
      expect(available).toEqual(["openrouter"]);
    });
  });

  test("unknown provider id throws", () => {
    expect(() => getInferenceRegistry().getProvider("missing")).toThrow(/Unknown inference/);
  });
});