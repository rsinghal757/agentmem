import { describe, expect, it } from "bun:test";
import { vaultToolAffectedPaths } from "./vault-tool-affected-paths";

describe("vaultToolAffectedPaths", () => {
  it("returns write path from input and output", () => {
    expect(
      vaultToolAffectedPaths(
        "vault_write",
        { path: "concepts/a.md", content: "#", reason: "r" },
        { success: true, path: "concepts/a.md" },
      ),
    ).toEqual(["concepts/a.md"]);
  });

  it("returns both paths for vault_link", () => {
    expect(
      vaultToolAffectedPaths(
        "vault_link",
        {
          fromPath: "a.md",
          toPath: "people/b.md",
          context: "knows",
        },
        { success: true, fromPath: "a.md", toPath: "people/b.md" },
      ),
    ).toEqual(["a.md", "people/b.md"]);
  });

  it("returns delete path", () => {
    expect(
      vaultToolAffectedPaths(
        "vault_delete",
        { path: "trash/old.md", reason: "gone" },
        { success: true, path: "trash/old.md" },
      ),
    ).toEqual(["trash/old.md"]);
  });
});