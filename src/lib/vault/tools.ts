import { tool } from "ai";
import { z } from "zod/v4";
import type { VaultStorage } from "@/types/vault";
import { getPolicyVaultStorage } from "./storage";
import { VaultServerEncryptedNoteError } from "./server/vault-encryption-errors";
import {
  parseFrontmatter,
  extractWikilinks,
  addWikilinkToContent,
  countWords,
} from "./markdown";
import { vaultSearch } from "./search";
import { normalizeVaultPath } from "./paths";

/**
 * Create all vault tools scoped to a specific user.
 * These tools are used by the ToolLoopAgent to manage the vault.
 */
export function createVaultTools(
  userId: string,
  storage: VaultStorage = getPolicyVaultStorage(userId),
) {
  return {
    vault_read: tool({
      description:
        "Read a vault note by path. Use before answering questions about topics that might already be documented.",
      inputSchema: z.object({
        path: z
          .string()
          .describe('Relative path like "concepts/typescript.md"'),
      }),
      execute: async ({
        path,
      }: {
        path: string;
      }) => {
        const normalizedPath = normalizeVaultPath(path);
        try {
          const content = await storage.read(userId, normalizedPath);
          if (!content) {
            return { found: false as const, path: normalizedPath };
          }
          const metadata = parseFrontmatter(content);
          const wikilinks = extractWikilinks(content);
          return {
            found: true as const,
            content,
            metadata,
            wikilinks,
            path: normalizedPath,
          };
        } catch (error) {
          if (error instanceof VaultServerEncryptedNoteError) {
            return {
              found: false as const,
              path: normalizedPath,
              error: error.message,
            };
          }
          throw error;
        }
      },
    }),

    vault_write: tool({
      description:
        "Create or update a vault note. Use to persist knowledge, user preferences, decisions, or anything worth remembering long-term. Always include YAML frontmatter with title, tags, type, created, updated.",
      inputSchema: z.object({
        path: z
          .string()
          .describe('Where to save, e.g. "concepts/typescript.md"'),
        content: z
          .string()
          .describe("Full markdown content including YAML frontmatter"),
        reason: z
          .string()
          .describe("Why this note is being created/updated"),
      }),
      execute: async ({
        path,
        content,
        reason,
      }: {
        path: string;
        content: string;
        reason: string;
      }) => {
        const normalizedPath = normalizeVaultPath(path);
        try {
          await storage.write(userId, normalizedPath, content);
          const metadata = parseFrontmatter(content);
          const wikilinks = extractWikilinks(content);
          const words = countWords(content);

          console.log("[Vault Tools] write", {
            userId,
            path: normalizedPath,
          });

          return {
            success: true,
            path: normalizedPath,
            reason,
            title: metadata?.title,
            tags: metadata?.tags,
            type: metadata?.type,
            wikilinkCount: wikilinks.length,
            wordCount: words,
          };
        } catch (error) {
          console.error("[Vault Tools] Write failed:", error);
          return {
            success: false,
            path: normalizedPath,
            reason,
            persisted: false,
            error:
              error instanceof Error
                ? error.message
                : "Unknown storage write error",
          };
        }
      },
    }),

    vault_search: tool({
      description:
        "Search the vault by keyword or semantic similarity. Use to check if a topic already exists before creating a new note.",
      inputSchema: z.object({
        query: z.string().describe("Search query"),
        mode: z
          .enum(["fulltext", "semantic"])
          .default("fulltext")
          .describe("Search mode: fulltext or semantic"),
        limit: z
          .number()
          .default(5)
          .describe("Maximum number of results"),
      }),
      execute: async ({
        query,
        mode,
        limit,
      }: {
        query: string;
        mode: "fulltext" | "semantic";
        limit: number;
      }) => {
        const results = await vaultSearch(userId, query, mode, limit, storage);
        return { results, count: results.length };
      },
    }),

    vault_list: tool({
      description:
        "List vault files in a directory to understand the current structure.",
      inputSchema: z.object({
        directory: z
          .string()
          .default("")
          .describe('Directory to list, e.g. "concepts/" or "" for root'),
        recursive: z
          .boolean()
          .default(false)
          .describe("Whether to list recursively"),
      }),
      execute: async ({
        directory,
        recursive,
      }: {
        directory: string;
        recursive: boolean;
      }) => {
        const files = await storage.list(userId, directory, recursive);
        return { files, count: files.length };
      },
    }),

    vault_link: tool({
      description:
        "Add a wikilink from one note to another. Use to strengthen the knowledge graph.",
      inputSchema: z.object({
        fromPath: z.string().describe("Source note path"),
        toPath: z.string().describe("Target note path"),
        context: z
          .string()
          .describe("Sentence describing the relationship"),
      }),
      execute: async ({
        fromPath,
        toPath,
        context,
      }: {
        fromPath: string;
        toPath: string;
        context: string;
      }) => {
        const normalizedFromPath = normalizeVaultPath(fromPath);
        const normalizedToPath = normalizeVaultPath(toPath);
        try {
          const content = await storage.read(userId, normalizedFromPath);
          if (!content) {
            return { success: false, error: `Note not found: ${normalizedFromPath}` };
          }

          const targetName =
            normalizedToPath.split("/").pop()?.replace(".md", "") || normalizedToPath;
          const updatedContent = addWikilinkToContent(
            content,
            targetName,
            context,
          );
          await storage.write(userId, normalizedFromPath, updatedContent);

          return { success: true, fromPath: normalizedFromPath, toPath: normalizedToPath, context };
        } catch (error) {
          if (error instanceof VaultServerEncryptedNoteError) {
            return { success: false, error: error.message };
          }
          if (error instanceof Error) {
            return { success: false, error: error.message };
          }
          throw error;
        }
      },
    }),

    vault_delete: tool({
      description: "Delete an outdated or incorrect note from the vault.",
      inputSchema: z.object({
        path: z.string().describe("Path of the note to delete"),
        reason: z.string().describe("Why this note is being deleted"),
      }),
      execute: async ({
        path,
        reason,
      }: {
        path: string;
        reason: string;
      }) => {
        const normalizedPath = normalizeVaultPath(path);
        const exists = await storage.exists(userId, normalizedPath);
        if (!exists) {
          return { success: false, error: `Note not found: ${normalizedPath}` };
        }
        await storage.delete(userId, normalizedPath);
        return { success: true, path: normalizedPath, reason };
      },
    }),
  };
}
