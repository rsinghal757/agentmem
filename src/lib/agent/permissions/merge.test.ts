import { describe, expect, it } from "bun:test";
import { mergeAuthoritativeAgentPolicy } from "./merge";
import { DEFAULT_AGENT_PERMISSION_POLICY } from "./defaults";

describe("mergeAuthoritativeAgentPolicy", () => {
  it("rejects client attempts to relax delete approval", () => {
    const merged = mergeAuthoritativeAgentPolicy(DEFAULT_AGENT_PERMISSION_POLICY, {
      ...DEFAULT_AGENT_PERMISSION_POLICY,
      requireApprovalForDelete: false,
      allowDelete: true,
    });
    expect(merged.requireApprovalForDelete).toBe(true);
  });

  it("intersects hierarchical folder scopes using the more specific path", () => {
    const merged = mergeAuthoritativeAgentPolicy(
      {
        ...DEFAULT_AGENT_PERMISSION_POLICY,
        readScope: { kind: "folders", folders: ["projects"] },
      },
      {
        readScope: { kind: "folders", folders: ["projects/public"] },
      },
    );
    expect(merged.readScope).toEqual({
      kind: "folders",
      folders: ["projects/public"],
    });
  });

  it("rejects client attempts to widen read scope beyond folders", () => {
    const merged = mergeAuthoritativeAgentPolicy(
      {
        ...DEFAULT_AGENT_PERMISSION_POLICY,
        readScope: { kind: "folders", folders: ["projects"] },
      },
      { readScope: { kind: "vault" } },
    );
    expect(merged.readScope).toEqual({ kind: "folders", folders: ["projects"] });
  });
});