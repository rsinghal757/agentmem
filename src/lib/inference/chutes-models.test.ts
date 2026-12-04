import { describe, expect, test } from "bun:test";
import { mapChutesApiModels, parseChutesModelsResponse } from "./chutes-models";

describe("chutes model catalogue parsing", () => {
  test("parseChutesModelsResponse preserves catalogue shape", () => {
    const models = parseChutesModelsResponse({
      data: [
        {
          id: "demo",
          context_length: 128000,
          confidential_compute: true,
          supported_features: ["tools"],
        },
      ],
    });
    expect(models[0]).toMatchObject({
      id: "demo",
      contextLength: 128000,
      tools: true,
      confidentialCompute: true,
      privacy: {
        noteContentLeavesDevice: true,
        confidentialCompute: true,
        retention: "unknown",
      },
    });
  });

  test("mapChutesApiModels handles missing optional fields", () => {
    const models = mapChutesApiModels([{ id: "bare" }]);
    expect(models[0]?.tools).toBe(false);
    expect(models[0]?.privacy?.confidentialCompute).toBe(false);
  });
});