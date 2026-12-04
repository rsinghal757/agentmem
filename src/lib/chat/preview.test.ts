import { describe, expect, test } from "bun:test";
import { previewFromContent } from "./preview";

describe("previewFromContent", () => {
  test("trims and truncates to 120 chars", () => {
    const long = `  ${"a".repeat(200)}  `;
    expect(previewFromContent(long)).toHaveLength(120);
    expect(previewFromContent("  hello  ")).toBe("hello");
  });
});