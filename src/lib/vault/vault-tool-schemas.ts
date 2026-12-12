import { z } from "zod/v4";

export const vaultReadInputSchema = z.object({
  path: z.string().describe('Relative path like "concepts/typescript.md"'),
});

export const vaultWriteInputSchema = z.object({
  path: z.string().describe('Where to save, e.g. "concepts/typescript.md"'),
  content: z
    .string()
    .describe("Full markdown content including YAML frontmatter"),
  reason: z.string().describe("Why this note is being created/updated"),
  expectedRevisionId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Revision id from vault_read (null when creating). Required for updates to existing notes; rejects stale concurrent writes. Omit only for brand-new creates or when the session already tracked the revision via vault_read.",
    ),
});

export const vaultSearchInputSchema = z.object({
  query: z.string().describe("Search query"),
  mode: z
    .enum(["fulltext", "semantic"])
    .default("fulltext")
    .describe("Search mode: fulltext or semantic"),
  limit: z.number().default(5).describe("Maximum number of results"),
});

export const vaultListInputSchema = z.object({
  directory: z
    .string()
    .default("")
    .describe('Directory to list, e.g. "concepts/" or "" for root'),
  recursive: z
    .boolean()
    .default(false)
    .describe("Whether to list recursively"),
});

export const vaultLinkInputSchema = z.object({
  fromPath: z.string().describe("Source note path"),
  toPath: z.string().describe("Target note path"),
  context: z.string().describe("Sentence describing the relationship"),
  expectedRevisionId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Revision id of fromPath from vault_read. Required for existing notes; rejects stale concurrent link edits.",
    ),
});

export const vaultDeleteInputSchema = z.object({
  path: z.string().describe("Path of the note to delete"),
  reason: z.string().describe("Why this note is being deleted"),
  expectedRevisionId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Revision id from vault_read. Required; rejects stale concurrent deletes and unconditional overwrites.",
    ),
});

export type VaultReadInput = z.infer<typeof vaultReadInputSchema>;
export type VaultWriteInput = z.infer<typeof vaultWriteInputSchema>;
export type VaultSearchInput = z.infer<typeof vaultSearchInputSchema>;
export type VaultListInput = z.infer<typeof vaultListInputSchema>;
export type VaultLinkInput = z.infer<typeof vaultLinkInputSchema>;
export type VaultDeleteInput = z.infer<typeof vaultDeleteInputSchema>;