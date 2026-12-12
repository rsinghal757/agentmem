import { describe, expect, it } from "bun:test";
import {
  agentSettingsPatchSchema,
  legacyBrokenPatchSchema,
  mergeAgentSettingsPatch,
} from "./agent-settings-patch";
import type { AgentSettings } from "@/types/agent-permissions";

const restrictiveSettings: AgentSettings = {
  policy: {
    readScope: { kind: "folders", folders: ["team/private"] },
    allowCreate: false,
    allowUpdate: false,
    allowDelete: false,
    allowLink: false,
    requireApprovalForDelete: true,
    requireApprovalForWriteOnExisting: true,
    substantialNoteWordThreshold: 120,
    requireApprovalForLink: true,
    folderPermissions: [],
  },
  contextDisclosure: {
    includeCoreMemory: false,
    excludedPathPrefixes: ["team/private/secret", "drafts"],
    showNotesUsedInTurn: false,
  },
};

type PatchCase = {
  name: string;
  body: unknown;
  assert: (merged: AgentSettings) => void;
};

const patchCases: PatchCase[] = [
  {
    name: "policy.allowDelete only",
    body: { policy: { allowDelete: true } },
    assert: (merged) => {
      expect(merged.policy.allowDelete).toBe(true);
      expect(merged.policy.readScope).toEqual(restrictiveSettings.policy.readScope);
      expect(merged.policy.allowUpdate).toBe(false);
      expect(merged.policy.substantialNoteWordThreshold).toBe(120);
    },
  },
  {
    name: "policy.readScope only",
    body: {
      policy: { readScope: { kind: "folders", folders: ["team/private"] } },
    },
    assert: (merged) => {
      expect(merged.policy.readScope).toEqual(restrictiveSettings.policy.readScope);
      expect(merged.policy.allowDelete).toBe(false);
    },
  },
  {
    name: "contextDisclosure flag only",
    body: { contextDisclosure: { showNotesUsedInTurn: true } },
    assert: (merged) => {
      expect(merged.contextDisclosure.showNotesUsedInTurn).toBe(true);
      expect(merged.contextDisclosure.excludedPathPrefixes).toEqual(
        restrictiveSettings.contextDisclosure.excludedPathPrefixes,
      );
      expect(merged.contextDisclosure.includeCoreMemory).toBe(false);
    },
  },
  {
    name: "empty body",
    body: {},
    assert: (merged) => {
      expect(merged).toEqual(restrictiveSettings);
    },
  },
  {
    name: "nested policy thresholds",
    body: { policy: { substantialNoteWordThreshold: 40 } },
    assert: (merged) => {
      expect(merged.policy.substantialNoteWordThreshold).toBe(40);
      expect(merged.policy.requireApprovalForLink).toBe(true);
    },
  },
];

describe("agent settings PATCH merge", () => {
  for (const testCase of patchCases) {
    it(`preserves omitted fields: ${testCase.name}`, () => {
      const patch = agentSettingsPatchSchema.parse(testCase.body);
      const merged = mergeAgentSettingsPatch(restrictiveSettings, patch);
      testCase.assert(merged);
    });
  }

  it("legacy partial schema would widen read scope via defaults (regression guard)", () => {
    const body = { policy: { allowDelete: true } };
    const legacy = legacyBrokenPatchSchema.parse(body);
    expect(legacy.policy?.readScope).toBeDefined();
    expect(legacy.policy?.readScope?.kind).toBe("vault");

    const merged = mergeAgentSettingsPatch(restrictiveSettings, {
      policy: { allowDelete: true },
    });
    expect(merged.policy.readScope.kind).toBe("folders");
  });
});