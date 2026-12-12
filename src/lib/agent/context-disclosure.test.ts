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
      ).text,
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
      ).text,
    ).toBe("");
  });

  it("omits core when read scope is none", () => {
    expect(
      resolveCoreContextForAgent(
        {
          includeCoreMemory: true,
          excludedPathPrefixes: [],
          showNotesUsedInTurn: true,
        },
        "SECRET_USER_CORE_PAYLOAD",
        {
          readScope: { kind: "none" },
          allowCreate: true,
          allowUpdate: true,
          allowDelete: false,
          allowLink: true,
          requireApprovalForDelete: true,
          requireApprovalForWriteOnExisting: true,
          substantialNoteWordThreshold: 80,
          requireApprovalForLink: false,
          folderPermissions: [],
        },
      ).text,
    ).toBe("");
  });

  it("omits core when _core.md is outside folder scope", () => {
    expect(
      resolveCoreContextForAgent(
        {
          includeCoreMemory: true,
          excludedPathPrefixes: [],
          showNotesUsedInTurn: true,
        },
        "SECRET_USER_CORE_PAYLOAD",
        {
          readScope: { kind: "folders", folders: ["projects"] },
          allowCreate: true,
          allowUpdate: true,
          allowDelete: false,
          allowLink: true,
          requireApprovalForDelete: true,
          requireApprovalForWriteOnExisting: true,
          substantialNoteWordThreshold: 80,
          requireApprovalForLink: false,
          folderPermissions: [],
        },
      ).text,
    ).toBe("");
  });
});