import { describe, expect, it } from "bun:test";
import { buildLineDiffSummary } from "./agent-edit-audit";

describe("buildLineDiffSummary", () => {
  it("summarizes changed lines", () => {
    expect(buildLineDiffSummary("a\nb\n", "a\nc\n")).toContain("differ");
  });
});