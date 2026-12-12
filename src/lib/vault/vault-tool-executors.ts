import type { VaultStorage } from "@/types/vault";
import {
  parseFrontmatter,
  extractWikilinks,
  addWikilinkToContent,
  countWords,
} from "./markdown";
import { vaultSearch } from "./search";
import { normalizeVaultPath } from "./paths";
import { VaultServerEncryptedNoteError } from "./server/vault-encryption-errors";
import { VaultRevisionConflictError } from "./errors";
import {
  deleteNoteWithExpectedRevision,
  writeNoteWithExpectedRevision,
} from "./expected-revision-mutation";
import { isRevisionCapableStorage } from "./note-revision-engine";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultListInputSchema,
  vaultReadInputSchema,
  vaultSearchInputSchema,
  vaultWriteInputSchema,
} from "./vault-tool-schemas";
import {
  isVaultToolName,
  type VaultToolName,
} from "./vault-tool-names";
import type { VaultToolExecutorContext } from "./vault-tool-context";
import { isVaultNoteContentMissing } from "./retrieval/vault-note-content";

function conflictToolResult(
  error: VaultRevisionConflictError,
  extra: Record<string, unknown> = {},
) {
  return {
    success: false as const,
    conflict: true as const,
    error: error.message,
    path: error.path,
    expectedRevisionId: error.expectedRevisionId,
    actualRevisionId: error.actualRevisionId,
    orphanRevisionId: error.preservation.orphanRevisionId,
    conflictPath: error.preservation.conflictPath,
    ...extra,
  };
}

export type VaultToolOutput = Awaited<ReturnType<typeof executeVaultTool>>;

export async function executeVaultTool(
  toolName: VaultToolName,
  userId: string,
  storage: VaultStorage,
  rawInput: unknown,
  context: VaultToolExecutorContext = {},
): Promise<unknown> {
  if (!userId.trim()) {
    throw new Error("Vault tools require an authenticated user id");
  }

  switch (toolName) {
    case "vault_read": {
      const { path } = vaultReadInputSchema.parse(rawInput);
      return executeVaultRead(userId, storage, path);
    }
    case "vault_write": {
      const input = vaultWriteInputSchema.parse(rawInput);
      return executeVaultWrite(userId, storage, input);
    }
    case "vault_search": {
      const input = vaultSearchInputSchema.parse(rawInput);
      return executeVaultSearch(userId, storage, input, context);
    }
    case "vault_list": {
      const input = vaultListInputSchema.parse(rawInput);
      return executeVaultList(userId, storage, input);
    }
    case "vault_link": {
      const input = vaultLinkInputSchema.parse(rawInput);
      return executeVaultLink(userId, storage, input);
    }
    case "vault_delete": {
      const input = vaultDeleteInputSchema.parse(rawInput);
      return executeVaultDelete(userId, storage, input);
    }
    default: {
      const _exhaustive: never = toolName;
      throw new Error(`Unknown vault tool: ${_exhaustive}`);
    }
  }
}

export function parseVaultToolInvocation(
  toolName: string,
  rawInput: unknown,
): { toolName: VaultToolName; input: unknown } {
  if (!isVaultToolName(toolName)) {
    throw new Error(`Unsupported tool: ${toolName}`);
  }
  return { toolName, input: rawInput };
}

export async function executeVaultRead(
  userId: string,
  storage: VaultStorage,
  path: string,
) {
  const normalizedPath = normalizeVaultPath(path);
  try {
    const content = await storage.read(userId, normalizedPath);
    if (isVaultNoteContentMissing(content)) {
      return { found: false as const, path: normalizedPath };
    }
    const metadata = parseFrontmatter(content);
    const wikilinks = extractWikilinks(content);
    const head = isRevisionCapableStorage(storage)
      ? await storage.getNoteHead(userId, normalizedPath)
      : null;
    return {
      found: true as const,
      content,
      metadata,
      wikilinks,
      path: normalizedPath,
      noteId: head?.noteId ?? null,
      currentRevisionId: head?.currentRevisionId ?? null,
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
}

export async function executeVaultWrite(
  userId: string,
  storage: VaultStorage,
  input: {
    path: string;
    content: string;
    reason: string;
    expectedRevisionId?: string | null;
  },
) {
  const normalizedPath = normalizeVaultPath(input.path);
  try {
    if (input.expectedRevisionId !== undefined) {
      await writeNoteWithExpectedRevision(
        storage,
        userId,
        normalizedPath,
        input.content,
        input.expectedRevisionId,
      );
    } else {
      await storage.write(userId, normalizedPath, input.content);
    }
    const metadata = parseFrontmatter(input.content);
    const wikilinks = extractWikilinks(input.content);
    const words = countWords(input.content);
    const headAfter = isRevisionCapableStorage(storage)
      ? await storage.getNoteHead(userId, normalizedPath)
      : null;

    return {
      success: true,
      path: normalizedPath,
      reason: input.reason,
      title: metadata?.title,
      tags: metadata?.tags,
      type: metadata?.type,
      wikilinkCount: wikilinks.length,
      wordCount: words,
      currentRevisionId: headAfter?.currentRevisionId ?? null,
      noteId: headAfter?.noteId ?? null,
    };
  } catch (error) {
    if (error instanceof VaultRevisionConflictError) {
      return conflictToolResult(error, {
        reason: input.reason,
        persisted: false,
      });
    }
    return {
      success: false,
      path: normalizedPath,
      reason: input.reason,
      persisted: false,
      error:
        error instanceof Error ? error.message : "Unknown storage write error",
    };
  }
}

export async function executeVaultSearch(
  userId: string,
  storage: VaultStorage,
  input: { query: string; mode: "fulltext" | "semantic"; limit: number },
  context: VaultToolExecutorContext = {},
) {
  const embeddingsEnabled = Boolean(context.embeddingsEnabled);
  const results = await vaultSearch(
    userId,
    input.query,
    input.mode,
    input.limit,
    storage,
    { embeddingsEnabled },
  );
  return { results, count: results.length };
}

export async function executeVaultList(
  userId: string,
  storage: VaultStorage,
  input: { directory: string; recursive: boolean },
) {
  const files = await storage.list(userId, input.directory, input.recursive);
  return { files, count: files.length };
}

export async function executeVaultLink(
  userId: string,
  storage: VaultStorage,
  input: {
    fromPath: string;
    toPath: string;
    context: string;
    expectedRevisionId?: string | null;
  },
) {
  const normalizedFromPath = normalizeVaultPath(input.fromPath);
  const normalizedToPath = normalizeVaultPath(input.toPath);
  try {
    const content = await storage.read(userId, normalizedFromPath);
    if (isVaultNoteContentMissing(content)) {
      return {
        success: false,
        error: `Note not found: ${normalizedFromPath}`,
      };
    }

    const targetName =
      normalizedToPath.split("/").pop()?.replace(".md", "") || normalizedToPath;
    const updatedContent = addWikilinkToContent(
      content,
      targetName,
      input.context,
    );

    if (input.expectedRevisionId !== undefined) {
      await writeNoteWithExpectedRevision(
        storage,
        userId,
        normalizedFromPath,
        updatedContent,
        input.expectedRevisionId,
      );
    } else {
      await storage.write(userId, normalizedFromPath, updatedContent);
    }

    return {
      success: true,
      fromPath: normalizedFromPath,
      toPath: normalizedToPath,
      context: input.context,
    };
  } catch (error) {
    if (error instanceof VaultRevisionConflictError) {
      return conflictToolResult(error, {
        fromPath: normalizedFromPath,
        toPath: normalizedToPath,
      });
    }
    if (error instanceof VaultServerEncryptedNoteError) {
      return { success: false, error: error.message };
    }
    if (error instanceof Error) {
      return { success: false, error: error.message };
    }
    throw error;
  }
}

export async function executeVaultDelete(
  userId: string,
  storage: VaultStorage,
  input: {
    path: string;
    reason: string;
    expectedRevisionId?: string | null;
  },
) {
  const normalizedPath = normalizeVaultPath(input.path);
  const exists = await storage.exists(userId, normalizedPath);
  if (!exists) {
    return { success: false, error: `Note not found: ${normalizedPath}` };
  }

  try {
    if (input.expectedRevisionId !== undefined) {
      await deleteNoteWithExpectedRevision(
        storage,
        userId,
        normalizedPath,
        input.expectedRevisionId,
      );
    } else {
      await storage.delete(userId, normalizedPath);
    }
    return { success: true, path: normalizedPath, reason: input.reason };
  } catch (error) {
    if (error instanceof VaultRevisionConflictError) {
      return conflictToolResult(error, { reason: input.reason });
    }
    throw error;
  }
}