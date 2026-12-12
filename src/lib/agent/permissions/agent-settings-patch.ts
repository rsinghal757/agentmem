import { z } from "zod";
import {
  agentContextDisclosureSchema,
  agentPermissionPolicySchema,
  agentSettingsSchema,
  type AgentContextDisclosure,
  type AgentPermissionPolicy,
  type AgentSettings,
} from "@/types/agent-permissions";

/** Patch schemas intentionally omit Zod `.default()` so partial bodies do not materialize defaults. */
const agentReadScopePatchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("vault") }),
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("folders"),
    folders: z.array(z.string().min(1)).max(64),
  }),
]);

const agentFolderPermissionRulePatchSchema = z.object({
  path: z.string().min(1).max(512),
  level: z.enum(["read-write", "read-only", "ask", "deny"]),
});

export const agentPermissionPolicyPatchSchema = z.object({
  readScope: agentReadScopePatchSchema.optional(),
  allowCreate: z.boolean().optional(),
  allowUpdate: z.boolean().optional(),
  allowDelete: z.boolean().optional(),
  allowLink: z.boolean().optional(),
  requireApprovalForDelete: z.boolean().optional(),
  requireApprovalForWriteOnExisting: z.boolean().optional(),
  substantialNoteWordThreshold: z.number().int().min(1).max(10_000).optional(),
  requireApprovalForLink: z.boolean().optional(),
  folderPermissions: z.array(agentFolderPermissionRulePatchSchema).max(128).optional(),
});

export const agentContextDisclosurePatchSchema = z.object({
  includeCoreMemory: z.boolean().optional(),
  excludedPathPrefixes: z.array(z.string()).max(128).optional(),
  showNotesUsedInTurn: z.boolean().optional(),
});

export const agentSettingsPatchSchema = z.object({
  policy: agentPermissionPolicyPatchSchema.optional(),
  contextDisclosure: agentContextDisclosurePatchSchema.optional(),
});

export type AgentSettingsPatch = z.infer<typeof agentSettingsPatchSchema>;

function mergeDefinedFields<T extends Record<string, unknown>>(
  base: T,
  patch: Partial<T>,
): T {
  const next = { ...base };
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = patch[key];
    if (value !== undefined) {
      next[key] = value as T[keyof T];
    }
  }
  return next;
}

export function mergeAgentSettingsPatch(
  current: AgentSettings,
  patch: AgentSettingsPatch,
): AgentSettings {
  const policy: AgentPermissionPolicy = patch.policy
    ? mergeDefinedFields(current.policy, patch.policy)
    : current.policy;
  const contextDisclosure: AgentContextDisclosure = patch.contextDisclosure
    ? mergeDefinedFields(current.contextDisclosure, patch.contextDisclosure)
    : current.contextDisclosure;

  return agentSettingsSchema.parse({ policy, contextDisclosure });
}

/** @internal Exported for tests comparing broken Zod partial+default behavior. */
export const legacyBrokenPatchSchema = agentSettingsSchema.partial().extend({
  policy: agentPermissionPolicySchema.partial().optional(),
  contextDisclosure: agentContextDisclosureSchema.partial().optional(),
});