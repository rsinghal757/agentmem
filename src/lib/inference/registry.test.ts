import { describe, expect, test, afterEach } from "bun:test";
import { getInferenceRegistry, setInferenceRegistry } from "./registry";

describe("inference provider registry", () => {
  afterEach(() => {
    setInferenceRegistry(null);
  });

  test("defaults to OpenRouter", () => {
    const registry = getInferenceRegistry();
    expect(registry.getDefaultProviderId()).toBe("openrouter");
    expect(registry.getProvider().id).toBe("openrouter");
  });

  test("lists OpenRouter and Chutes extension providers", () => {
    const ids = getInferenceRegistry()
      .listProviders()
      .map((p) => p.id)
      .sort();
    expect(ids).toEqual(["chutes", "openrouter"]);
  });

  test("OpenRouter exposes default model metadata", async () => {
    const provider = getInferenceRegistry().getProvider("openrouter");
    const models = await provider.listModels();
    expect(models.length).toBeGreaterThan(0);
    expect(provider.capabilities.tools).toBe(true);
    expect(provider.createLanguageModel(models[0]!.id)).toBeDefined();
  });

  test("Chutes is registered but not callable yet", async () => {
    const provider = getInferenceRegistry().getProvider("chutes");
    expect(provider.privacyClass).toBe("remote-attested");
    expect(await provider.listModels()).toEqual([]);
    expect(() => provider.createLanguageModel("any")).toThrow(/not implemented/i);
  });

  test("unknown provider id throws", () => {
    expect(() => getInferenceRegistry().getProvider("missing")).toThrow(/Unknown inference/);
  });
});