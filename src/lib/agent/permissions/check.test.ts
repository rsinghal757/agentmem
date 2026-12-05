import { describe, expect, it } from "bun:test";
import { evaluateVaultToolPermission, isSubstantialNote } from "./check";
import { DEFAULT_AGENT_PERMISSION_POLICY } from "./defaults";

describe("evaluateVaultToolPermission", () => {
  const policy = {
    ...DEFAULT_AGENT_PERMISSION_POLICY,
    allowDelete: true,
  };

  it("denies delete when allowDelete is false", () => {
    const decision = evaluateVaultToolPermission(
      "vault_delete",
      { path: "x.md", reason: "cleanup" },
      { ...policy, allowDelete: false },
    );
    expect(decision.action).toBe("deny");
  });

  it("requires approval for delete by default", () => {
    const decision = evaluateVaultToolPermission(
      "vault_delete",
      { path: "x.md", reason: "cleanup" },
      policy,
    );
    expect(decision).toEqual(
      expect.objectContaining({ action: "require_approval" }),
    );
  });

  it("requires approval for substantial overwrites", () => {
    const existing = `${"# Title\n".repeat(40)}content`;
    expect(isSubstantialNote(existing, 80)).toBe(true);
    const decision = evaluateVaultToolPermission(
      "vault_write",
      { path: "big.md", content: "# New\n", reason: "update" },
      policy,
      { existingContent: existing },
    );
    expect(decision.action).toBe("require_approval");
  });

  it("allows approved substantial overwrite", () => {
    const existing = `${"# Title\n".repeat(40)}content`;
    const decision = evaluateVaultToolPermission(
      "vault_write",
      { path: "big.md", content: "# New\n", reason: "update" },
      policy,
      { existingContent: existing, approved: true },
    );
    expect(decision.action).toBe("allow");
  });

  it("approved write on existing note enforces allowUpdate not allowCreate", () => {
    const existing = `${"word ".repeat(90)}note`;
    const decision = evaluateVaultToolPermission(
      "vault_write",
      { path: "existing.md", content: "# replaced\n", reason: "update" },
      {
        ...policy,
        allowCreate: true,
        allowUpdate: false,
      },
      { existingContent: existing, approved: true },
    );
    expect(decision.action).toBe("deny");
  });

  it("approved write on missing note still requires allowCreate", () => {
    const decision = evaluateVaultToolPermission(
      "vault_write",
      { path: "new.md", content: "# new\n", reason: "create" },
      {
        ...policy,
        allowCreate: false,
        allowUpdate: true,
      },
      { existingContent: null, approved: true },
    );
    expect(decision.action).toBe("deny");
  });

  it("blocks read outside folder scope", () => {
    const decision = evaluateVaultToolPermission(
      "vault_read",
      { path: "secret/private.md" },
      {
        ...policy,
        readScope: { kind: "folders", folders: ["projects"] },
      },
    );
    expect(decision.action).toBe("deny");
  });
});