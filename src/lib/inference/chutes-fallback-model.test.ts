import { describe, expect, test } from "bun:test";
import { ChutesInferenceProvider, resetChutesModelCache } from "./chutes-provider";

describe("Chutes catalogue fetch failure fallback", () => {
  test("does not invent confidentialCompute on fallback row", async () => {
    process.env.CHUTES_API_KEY = "cpk_test";
    process.env.CHUTES_MODEL = "plain/model";
    resetChutesModelCache();
    const provider = new ChutesInferenceProvider(async () => {
      throw new Error("network");
    });
    const models = await provider.listModels();
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe("plain/model");
    expect(models[0]?.confidentialCompute).toBeUndefined();
    expect(models[0]?.privacy?.confidentialCompute).toBe("unknown");
    delete process.env.CHUTES_API_KEY;
    delete process.env.CHUTES_MODEL;
    resetChutesModelCache();
  });
});