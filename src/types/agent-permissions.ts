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
});

export type AgentPermissionPolicy = z.infer<typeof agentPermissionPolicySchema>;

export const agentContextDisclosureSchema = z.object({
  includeCoreMemory: z.boolean().default(true),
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