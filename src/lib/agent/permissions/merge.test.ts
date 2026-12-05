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

  it("does not widen scope when folder casing differs between authoritative and client", () => {
    const cases = [
      {
        auth: ["Projects"],
        client: ["projects/public"],
      },
      {
        auth: ["projects/public"],
        client: ["Projects"],
      },
      {
        auth: ["Projects/Public"],
        client: ["projects/public"],
      },
      {
        auth: ["PROJECTS"],
        client: ["projects"],
      },
    ] as const;

    for (const { auth, client } of cases) {
      const merged = mergeAuthoritativeAgentPolicy(
        {
          ...DEFAULT_AGENT_PERMISSION_POLICY,
          readScope: { kind: "folders", folders: [...auth] },
        },
        { readScope: { kind: "folders", folders: [...client] } },
      );
      expect(merged.readScope).toEqual({ kind: "none" });
    }
  });

  it("intersects same-casing hierarchical folders to the narrower path", () => {
    const merged = mergeAuthoritativeAgentPolicy(
      {
        ...DEFAULT_AGENT_PERMISSION_POLICY,
        readScope: { kind: "folders", folders: ["projects"] },
      },
      { readScope: { kind: "folders", folders: ["projects/public"] } },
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