import { describe, expect, it } from "bun:test";
import { resolveCoreContextForAgent } from "./context-disclosure";

describe("resolveCoreContextForAgent", () => {
  it("omits core when disabled", () => {
    expect(
      resolveCoreContextForAgent(
        {
          includeCoreMemory: false,
          excludedPathPrefixes: [],
          showNotesUsedInTurn: true,
        },
        "secret core",
      ),
    ).toBe("");
  });

  it("omits core when path excluded", () => {
    expect(
      resolveCoreContextForAgent(
        {
          includeCoreMemory: true,
          excludedPathPrefixes: ["_core.md"],
          showNotesUsedInTurn: true,
        },
        "secret core",
      ),
    ).toBe("");
  });
});