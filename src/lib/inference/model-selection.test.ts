import { describe, expect, test } from "bun:test";
import { pickListedModelId } from "./model-selection";

describe("pickListedModelId", () => {
  const models = [{ id: "live/a" }, { id: "live/b" }];

  test("returns first listed model when preferred ids are absent from catalogue", () => {
    expect(pickListedModelId(models, "retired/model", "also/missing")).toBe("live/a");
  });

  test("returns matching preferred id when present", () => {
    expect(pickListedModelId(models, "retired/model", "live/b")).toBe("live/b");
  });

  test("returns empty string when catalogue empty and no preferred id", () => {
    expect(pickListedModelId([], undefined)).toBe("");
  });
});