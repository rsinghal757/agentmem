import { describe, expect, test, afterEach } from "bun:test";
import { ChutesInferenceProvider, resetChutesModelCache } from "./chutes-provider";

describe("ChutesInferenceProvider", () => {
  afterEach(() => {
    resetChutesModelCache();
    delete process.env.CHUTES_API_KEY;
    delete process.env.CHUTES_MODEL;
  });

  test("listModels maps catalogue privacy and tool flags from mocked API", async () => {
    process.env.CHUTES_API_KEY = "cpk_test";
    const provider = new ChutesInferenceProvider(async () => ({
      data: [
        {
          id: "Qwen/Qwen3.8-27B-TEE",
          context_length: 262144,
          supported_features: ["tools", "reasoning"],
          confidential_compute: true,
        },
        {
          id: "plain/model",
          supported_features: ["json_mode"],
          confidential_compute: false,
        },
      ],
    }));

    const models = await provider.listModels();
    expect(models).toHaveLength(2);
    expect(models[0]?.tools).toBe(true);
    expect(models[0]?.confidentialCompute).toBe(true);
    expect(models[0]?.privacy?.confidentialCompute).toBe(true);
    expect(models[1]?.tools).toBe(false);
    expect(models[1]?.privacy?.confidentialCompute).toBe(false);
  });

  test("createLanguageModel uses OpenAI-compatible client when key present", () => {
    process.env.CHUTES_API_KEY = "cpk_test";
    const provider = new ChutesInferenceProvider(async () => ({ data: [] }));
    const model = provider.createLanguageModel("Qwen/Qwen3.8-27B-TEE");
    expect(model).toBeDefined();
  });
});