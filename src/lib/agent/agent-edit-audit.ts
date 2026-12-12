import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { restoreRevisionWithExpectedHead } from "@/lib/vault/expected-revision-mutation";
import { VaultLockedError } from "@/lib/crypto/vault-session";
import type { NoteRevision, VaultStorage } from "@/types/vault";

export type AgentEditApprovalStatus =
  | "not_required"
  | "pending"
  | "approved"
  | "denied";

export type AgentEditExecutionStatus = "succeeded" | "failed";

/**
 * Persisted agent-edit audit row.
 *
 * New writes store revision references only — never plaintext Markdown bodies.
 * Legacy rows may still carry `previousContent` / `nextContent`; readers must
 * tolerate those fields without crashing.
 */
export interface AgentEditAuditEntry {
  id: string;
  userId: string;
  threadId: string | null;
  toolCallId: string;
  toolName: VaultToolName;
  path: string;
  reason: string;
  /** Revision id before the mutation (null when the note did not exist). */
  beforeRevisionId: string | null;
  /** Revision id after a successful mutation (null on failure / no persist). */
  afterRevisionId: string | null;
  /** Stable note id when known. */
  noteId: string | null;
  /**
   * @deprecated Legacy plaintext — never written by new code.
   * May exist on pre-encryption audit rows.
   */
  previousContent?: string | null;
  /**
   * @deprecated Legacy plaintext — never written by new code.
   * May exist on pre-encryption audit rows.
   */
  nextContent?: string | null;
  /** Non-sensitive line-change summary (no Markdown body). */
  diffSummary: string;
  approvalStatus: AgentEditApprovalStatus;
  executionStatus?: AgentEditExecutionStatus;
  failureMessage?: string | null;
  createdAt: number;
}

/** Strip plaintext Markdown fields before persisting an audit row. */
export function sanitizeAgentEditAuditEntryForStorage(
  entry: AgentEditAuditEntry,
): AgentEditAuditEntry {
  const {
    previousContent: _previousContent,
    nextContent: _nextContent,
    ...rest
  } = entry;
  return {
    ...rest,
    beforeRevisionId: entry.beforeRevisionId ?? null,
    afterRevisionId: entry.afterRevisionId ?? null,
    noteId: entry.noteId ?? null,
  };
}

export function canUndoAgentEdit(entry: AgentEditAuditEntry): boolean {
  const executionStatus = entry.executionStatus ?? "succeeded";
  if (executionStatus !== "succeeded") {
    return false;
  }
  if (entry.beforeRevisionId) {
    return true;
  }
  // Legacy rows only.
  return entry.previousContent != null && entry.previousContent !== undefined;
}

export function agentEditDisplayFailed(entry: AgentEditAuditEntry): boolean {
  return (entry.executionStatus ?? "succeeded") === "failed";
}

export function buildLineDiffSummary(
  before: string | null,
  after: string | null,
): string {
  const beforeLines = (before ?? "").split("\n");
  const afterLines = (after ?? "").split("\n");
  const max = Math.max(beforeLines.length, afterLines.length);
  let changed = 0;
  for (let i = 0; i < max; i += 1) {
    if ((beforeLines[i] ?? "") !== (afterLines[i] ?? "")) {
      changed += 1;
    }
  }
  if (changed === 0) {
    return "No line changes";
  }
  const delta = afterLines.length - beforeLines.length;
  const deltaLabel =
    delta === 0 ? "" : delta > 0 ? `, ${delta} lines net added` : `, ${-delta} lines net removed`;
  return `${changed} line(s) differ${deltaLabel}`;
}

export function extractAuditPathFromTool(
  toolName: VaultToolName,
  input: unknown,
  output: unknown,
): string | null {
  const args = (input ?? {}) as Record<string, unknown>;
  const result = (output ?? {}) as Record<string, unknown>;
  if (typeof args.path === "string") {
    return args.path;
  }
  if (typeof args.fromPath === "string") {
    return args.fromPath;
  }
  if (typeof result.path === "string") {
    return result.path;
  }
  if (typeof result.fromPath === "string") {
    return result.fromPath;
  }
  return null;
}

export type ResolvedAgentEditContents =
  | { status: "resolved"; previous: string | null; next: string | null }
  | { status: "locked" }
  | { status: "unavailable" };

function revisionBodyForDiff(
  revision: NoteRevision | null,
  role: "before" | "after",
): string | null {
  if (!revision) {
    return null;
  }
  // Delete tombstones retain the pre-delete body in `markdown`, but the
  // post-mutation note content is gone — treat after as null.
  if (revision.operation === "delete" && role === "after") {
    return null;
  }
  return revision.markdown;
}

/**
 * Resolve before/after Markdown for audit UI / diffs via encrypted vault storage.
 * Fails closed when the vault is locked (does not fall back to leaking ciphertext).
 */
export async function resolveAgentEditContents(
  entry: AgentEditAuditEntry,
  storage: VaultStorage,
  userId: string,
): Promise<ResolvedAgentEditContents> {
  const hasRevisionRefs =
    Boolean(entry.beforeRevisionId) || Boolean(entry.afterRevisionId);

  if (hasRevisionRefs) {
    if (!isRevisionCapableStorage(storage)) {
      return { status: "unavailable" };
    }
    try {
      const [beforeRev, afterRev] = await Promise.all([
        entry.beforeRevisionId
          ? storage.getRevision(userId, entry.beforeRevisionId)
          : Promise.resolve(null),
        entry.afterRevisionId
          ? storage.getRevision(userId, entry.afterRevisionId)
          : Promise.resolve(null),
      ]);
      return {
        status: "resolved",
        previous: revisionBodyForDiff(beforeRev, "before"),
        next: revisionBodyForDiff(afterRev, "after"),
      };
    } catch (error) {
      if (error instanceof VaultLockedError) {
        return { status: "locked" };
      }
      throw error;
    }
  }

  // Legacy plaintext rows (pre-encryption audit) — tolerate without crashing.
  if (entry.previousContent !== undefined || entry.nextContent !== undefined) {
    return {
      status: "resolved",
      previous: entry.previousContent ?? null,
      next: entry.nextContent ?? null,
    };
  }

  return { status: "unavailable" };
}

/** Undo a successful agent edit by restoring the before revision (or legacy body). */
export async function undoAgentEdit(
  entry: AgentEditAuditEntry,
  storage: VaultStorage,
  userId: string,
): Promise<void> {
  if (!canUndoAgentEdit(entry)) {
    throw new Error("Agent edit cannot be undone");
  }

  if (entry.beforeRevisionId && isRevisionCapableStorage(storage)) {
    // Require the live head to still be the agent edit's afterRevisionId so a
    // later user/agent edit is never silently destroyed by undo.
    await restoreRevisionWithExpectedHead(
      storage,
      userId,
      entry.beforeRevisionId,
      entry.afterRevisionId,
    );
    return;
  }

  if (entry.previousContent != null) {
    await storage.write(userId, entry.path, entry.previousContent);
    return;
  }

  throw new Error("Agent edit has no restore target");
}
