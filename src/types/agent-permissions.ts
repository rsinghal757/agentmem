import { z } from "zod";

export const agentReadScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("vault") }),
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("folders"),
    folders: z.array(z.string().min(1)).max(64),
  }),
]);

export type AgentReadScope = z.infer<typeof agentReadScopeSchema>;

export const agentFolderPermissionLevelSchema = z.enum([
  "read-write",
  "read-only",
  "ask",
  "deny",
]);

export type AgentFolderPermissionLevel = z.infer<
  typeof agentFolderPermissionLevelSchema
>;

export const agentFolderPermissionRuleSchema = z.object({
  path: z.string().min(1).max(512),
  level: agentFolderPermissionLevelSchema,
});

export type AgentFolderPermissionRule = z.infer<
  typeof agentFolderPermissionRuleSchema
>;

export const agentPermissionDenialCodeSchema = z.enum([
  "PATH_EXCLUDED",
  "FOLDER_DENIED",
  "FOLDER_READ_ONLY",
  "FOLDER_ASK",
  "OUT_OF_SCOPE",
  "CAPABILITY_DISABLED",
  "APPROVAL_REQUIRED",
  "UNKNOWN",
]);

export type AgentPermissionDenialCode = z.infer<
  typeof agentPermissionDenialCodeSchema
>;

export const agentPermissionPolicySchema = z.object({
  readScope: agentReadScopeSchema.default({ kind: "vault" }),
  allowCreate: z.boolean().default(true),
  allowUpdate: z.boolean().default(true),
  allowDelete: z.boolean().default(false),
  allowLink: z.boolean().default(true),
  requireApprovalForDelete: z.boolean().default(true),
  requireApprovalForWriteOnExisting: z.boolean().default(true),
  /** Notes at or above this word count require approval before overwrite. */
  substantialNoteWordThreshold: z.number().int().min(1).max(10_000).default(80),
  requireApprovalForLink: z.boolean().default(false),
  /**
   * Per-folder agent access levels. Most-specific matching folder prefix wins.
   * Levels: read-write | read-only | ask (mutations need approval) | deny.
   */
  folderPermissions: z.array(agentFolderPermissionRuleSchema).max(128).default([]),
});

export type AgentPermissionPolicy = z.infer<typeof agentPermissionPolicySchema>;

export const agentContextDisclosureSchema = z.object({
  includeCoreMemory: z.boolean().default(true),
  /**
   * Hard exclusions: paths / folder prefixes / simple globs the agent may never
   * read, search, list, index into context, or mutate.
   */
  excludedPathPrefixes: z.array(z.string()).max(128).default([]),
  showNotesUsedInTurn: z.boolean().default(true),
});

export type AgentContextDisclosure = z.infer<typeof agentContextDisclosureSchema>;

export const agentSettingsSchema = z.object({
  policy: agentPermissionPolicySchema,
  contextDisclosure: agentContextDisclosureSchema,
});

export type AgentSettings = z.infer<typeof agentSettingsSchema>;

export interface AgentSettingsStorage {
  getSettings(userId: string): Promise<AgentSettings | null>;
  saveSettings(userId: string, settings: AgentSettings): Promise<AgentSettings>;
}