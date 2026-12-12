"use client";

import type { ChatOnToolCallCallback, UIMessage } from "ai";
import { isVaultToolName } from "./local-tools";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { revalidateVaultCachesForPaths } from "@/lib/vault/client/revalidate-vault-swr";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import {
  isVaultToolMutation,
  vaultToolAffectedPaths,
} from "@/lib/vault/vault-tool-affected-paths";
import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
  AgentSettings,
} from "@/types/agent-permissions";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "./permission-aware-vault-tools";
import {
  shouldDeferLocalVaultToolExecution,
  toolCallHasApprovedApproval,
} from "./local-tool-approval";
import {
  sdkOwnsToolApprovalLifecycle,
  tryClaimToolCallExecution,
} from "./approval-reconciliation";
import { recordAgentEditAudit } from "./record-agent-edit";
import { trackNotePathUsage } from "./context-disclosure";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultWriteInputSchema,
} from "@/lib/vault/vault-tool-schemas";
import { normalizeVaultPath } from "@/lib/vault/paths";
import type { VaultStorage } from "@/types/vault";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { readVaultRetrievalSettings } from "@/lib/vault/retrieval/settings";
import {
  makeToolCallOrigin,
  stripToolCallOrigin,
  type AgentToolCallOrigin,
} from "./tool-call-origin";
import {
  describePendingLocalToolApproval,
  isDeferredLocalApprovalTool,
  type PendingLocalToolApproval,
} from "./pending-local-tool-approval";

export type AgentEditRevisionRef = {
  beforeRevisionId: string | null;
  afterRevisionId: string | null;
  noteId: string | null;
};

type AddToolOutput = {
  (options: {
    state?: "output-available";
    tool: string;
    toolCallId: string;
    output: unknown;
    errorText?: never;
  }): void;
  (options: {
    state: "output-error";
    tool: string;
    toolCallId: string;
    output?: never;
    errorText: string;
  }): void;
};

export interface ClientVaultToolHandlerOptions {
  userId: string | null;
  vaultCacheKey: string;
  threadId: string;
  addToolOutput: AddToolOutput;
  /** Vault mode for the in-flight chat request (not the live UI toggle). */
  getRequestVaultMode: () => VaultPersistenceMode | null;
  getMessages: () => UIMessage[];
  getAgentSettings: () => AgentSettings;
  onRegisterToolCallOrigin?: (
    toolCallId: string,
    origin: AgentToolCallOrigin,
  ) => void;
  onNotePathsUsed?: (paths: string[]) => void;
  onPendingWriteApproval?: (
    update:
      | { kind: "set"; pending: PendingWriteApproval }
      | { kind: "clear"; threadId: string; toolCallId: string },
  ) => void;
  onPendingLocalToolApproval?: (
    update:
      | { kind: "set"; pending: PendingLocalToolApproval }
      | { kind: "clear"; threadId: string; toolCallId: string },
  ) => void;
}

export function pendingWriteApprovalStorageKey(
  threadId: string,
  toolCallId: string,
): string {
  return `${threadId}::${toolCallId}`;
}

export type PendingWriteApproval = {
  threadId: string;
  toolCallId: string;
  originVaultMode: import("@/lib/vault/client/mode").VaultPersistenceMode | null;
  originUserId: string;
  originVaultCacheKey: string;
  path: string;
  reason: string;
  previousContent: string | null;
  nextContent: string;
  diffSummary: string;
  /** Live head when the proposal was deferred — re-checked on approve. */
  expectedRevisionId: string | null;
};

function toolCallIsProviderExecuted(
  toolCall: { providerExecuted?: boolean },
): boolean {
  return toolCall.providerExecuted === true;
}

function clientVaultToolErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof AgentPermissionDeniedError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return fallback;
}

function mutationPathForTool(
  toolName: VaultToolName,
  input: unknown,
): string | null {
  const bareInput = stripToolCallOrigin(input);
  switch (toolName) {
    case "vault_write": {
      const parsed = vaultWriteInputSchema.safeParse(bareInput);
      return parsed.success ? normalizeVaultPath(parsed.data.path) : null;
    }
    case "vault_delete": {
      const parsed = vaultDeleteInputSchema.safeParse(bareInput);
      return parsed.success ? normalizeVaultPath(parsed.data.path) : null;
    }
    case "vault_link": {
      const parsed = vaultLinkInputSchema.safeParse(bareInput);
      return parsed.success ? normalizeVaultPath(parsed.data.fromPath) : null;
    }
    default:
      return null;
  }
}

async function readHeadRevisionRef(
  userId: string,
  path: string | null,
  storage: VaultStorage,
): Promise<{ revisionId: string | null; noteId: string | null }> {
  if (!path || !isRevisionCapableStorage(storage)) {
    return { revisionId: null, noteId: null };
  }
  const head = await storage.getNoteHead(userId, path);
  if (!head || head.deleted) {
    return { revisionId: null, noteId: head?.noteId ?? null };
  }
  return {
    revisionId: head.currentRevisionId,
    noteId: head.noteId,
  };
}

/** Capture note head revision id before a mutating tool runs. */
export async function capturePreMutationRevisionRef(
  userId: string,
  toolName: VaultToolName,
  input: unknown,
  storage: VaultStorage,
): Promise<{ beforeRevisionId: string | null; noteId: string | null }> {
  const path = mutationPathForTool(toolName, input);
  const head = await readHeadRevisionRef(userId, path, storage);
  return {
    beforeRevisionId: head.revisionId,
    noteId: head.noteId,
  };
}

/** Capture note head revision id after a mutating tool completes. */
export async function capturePostMutationRevisionRef(
  userId: string,
  toolName: VaultToolName,
  input: unknown,
  output: unknown,
  storage: VaultStorage,
  noteIdHint: string | null = null,
): Promise<{ afterRevisionId: string | null; noteId: string | null }> {
  const success =
    output &&
    typeof output === "object" &&
    "success" in output &&
    (output as { success: boolean }).success === true;
  if (!success) {
    return { afterRevisionId: null, noteId: noteIdHint };
  }

  const path = mutationPathForTool(toolName, input);
  if (!path || !isRevisionCapableStorage(storage)) {
    return { afterRevisionId: null, noteId: noteIdHint };
  }

  // Live heads (create/update/link).
  const liveHead = await storage.getNoteHead(userId, path);
  if (liveHead) {
    return {
      afterRevisionId: liveHead.currentRevisionId,
      noteId: liveHead.noteId || noteIdHint,
    };
  }

  // Deletes tombstone the path — `getNoteHead` hides deleted rows. Prefer
  // noteId lookup (includes tombstones) so afterRevisionId still records.
  if (noteIdHint) {
    const byId = await storage.getNoteHeadById(userId, noteIdHint);
    if (byId) {
      return {
        afterRevisionId: byId.currentRevisionId,
        noteId: byId.noteId,
      };
    }
    const revisions = await storage.listRevisions(userId, noteIdHint);
    const latest = revisions.at(-1) ?? null;
    return {
      afterRevisionId: latest?.revisionId ?? null,
      noteId: noteIdHint,
    };
  }

  return { afterRevisionId: null, noteId: noteIdHint };
}

export async function capturePreMutationContent(
  userId: string,
  toolName: VaultToolName,
  input: unknown,
  storage: VaultStorage,
): Promise<string | null> {
  const path = mutationPathForTool(toolName, input);
  if (!path) {
    return null;
  }
  return storage.read(userId, path);
}

export async function capturePostMutationContent(
  userId: string,
  toolName: VaultToolName,
  input: unknown,
  output: unknown,
  storage: VaultStorage,
): Promise<string | null> {
  const success =
    output &&
    typeof output === "object" &&
    "success" in output &&
    (output as { success: boolean }).success === true;

  const bareInput = stripToolCallOrigin(input);
  switch (toolName) {
    case "vault_write": {
      const parsed = vaultWriteInputSchema.safeParse(bareInput);
      if (!parsed.success || !success) {
        return null;
      }
      return parsed.data.content;
    }
    case "vault_delete": {
      return success ? null : await capturePreMutationContent(userId, toolName, input, storage);
    }
    case "vault_link": {
      const parsed = vaultLinkInputSchema.safeParse(bareInput);
      if (!parsed.success || !success) {
        return null;
      }
      return storage.read(userId, normalizeVaultPath(parsed.data.fromPath));
    }
    default:
      return null;
  }
}

async function captureWriteSnapshot(
  userId: string,
  input: unknown,
): Promise<{
  previous: string | null;
  next: string | null;
  path: string | null;
  expectedRevisionId: string | null;
}> {
  const parsed = vaultWriteInputSchema.safeParse(stripToolCallOrigin(input));
  if (!parsed.success) {
    return { previous: null, next: null, path: null, expectedRevisionId: null };
  }
  const storage = getClientVaultStorage();
  const path = normalizeVaultPath(parsed.data.path);
  const previous = await storage.read(userId, path);
  if (parsed.data.expectedRevisionId !== undefined) {
    return {
      previous,
      next: parsed.data.content,
      path,
      expectedRevisionId: parsed.data.expectedRevisionId,
    };
  }
  const headRef = await readHeadRevisionRef(userId, path, storage);
  return {
    previous,
    next: parsed.data.content,
    path,
    expectedRevisionId: headRef.revisionId,
  };
}

/** Runs vault tool calls against IndexedDB when the model streams client-side tools. */
export function createClientVaultToolOnToolCall({
  userId,
  vaultCacheKey,
  threadId,
  addToolOutput,
  getRequestVaultMode,
  getMessages,
  getAgentSettings,
  onRegisterToolCallOrigin,
  onNotePathsUsed,
  onPendingWriteApproval,
  onPendingLocalToolApproval,
}: ClientVaultToolHandlerOptions): ChatOnToolCallCallback {
  /** Tracks vault_read revision ids for CAS when the model omits expectedRevisionId. */
  const knownRevisions = new Map<string, string | null>();

  return async ({ toolCall }) => {
    if (toolCall.dynamic) {
      return;
    }

    if (!isVaultToolName(toolCall.toolName)) {
      return;
    }

    if (getRequestVaultMode() !== "local") {
      return;
    }

    if (toolCallIsProviderExecuted(toolCall)) {
      return;
    }

    const toolName = toolCall.toolName;

    if (!userId) {
      addToolOutput({
        state: "output-error",
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        errorText: "Sign in required to run vault tools locally",
      });
      return;
    }

    const requestOrigin = makeToolCallOrigin(
      getRequestVaultMode(),
      userId,
      vaultCacheKey,
    );
    onRegisterToolCallOrigin?.(toolCall.toolCallId, requestOrigin);

    const messages = getMessages();
    const storage = getClientVaultStorage();
    const { policy: permissionPolicy, contextDisclosure } = getAgentSettings();

    try {
      const deferral = await shouldDeferLocalVaultToolExecution({
        toolName,
        toolCallId: toolCall.toolCallId,
        input: stripToolCallOrigin(toolCall.input),
        messages,
        policy: permissionPolicy,
        userId,
        storage,
        disclosure: contextDisclosure,
      });

      if (deferral.reason && !deferral.defer) {
        if (isVaultToolMutation(toolName)) {
          const blockedPre = await capturePreMutationContent(
            userId,
            toolName,
            toolCall.input,
            storage,
          );
          const blockedRef = await capturePreMutationRevisionRef(
            userId,
            toolName,
            toolCall.input,
            storage,
          );
          await recordAgentEditAudit({
            userId,
            threadId,
            toolCallId: toolCall.toolCallId,
            toolName,
            input: toolCall.input,
            output: null,
            previousContent: blockedPre,
            nextContent: null,
            beforeRevisionId: blockedRef.beforeRevisionId,
            afterRevisionId: null,
            noteId: blockedRef.noteId,
            reason:
              (toolCall.input as { reason?: string }).reason ?? "Agent edit",
            approvalStatus: "denied",
            executionError: deferral.reason,
          });
        }
        addToolOutput({
          state: "output-error",
          tool: toolName,
          toolCallId: toolCall.toolCallId,
          errorText: deferral.reason,
        });
        return;
      }

      if (deferral.defer) {
        if (sdkOwnsToolApprovalLifecycle(messages, toolCall.toolCallId)) {
          return;
        }
        if (toolName === "vault_write") {
          const snapshot = await captureWriteSnapshot(userId, toolCall.input);
          if (snapshot.path && snapshot.next !== null) {
            onPendingWriteApproval?.({
              kind: "set",
              pending: {
                threadId,
                toolCallId: toolCall.toolCallId,
                originVaultMode: requestOrigin.vaultMode,
                originUserId: requestOrigin.userId,
                originVaultCacheKey: requestOrigin.vaultCacheKey,
                path: snapshot.path,
                reason:
                  (toolCall.input as { reason?: string }).reason ??
                  "Agent update",
                previousContent: snapshot.previous,
                nextContent: snapshot.next,
                diffSummary: buildQuickDiff(snapshot.previous, snapshot.next),
                expectedRevisionId: snapshot.expectedRevisionId,
              },
            });
          } else {
            addToolOutput({
              state: "output-error",
              tool: toolName,
              toolCallId: toolCall.toolCallId,
              errorText:
                "Deferred write could not show an approval prompt (invalid path or content)",
            });
          }
          return;
        }

        if (isDeferredLocalApprovalTool(toolName)) {
          if (onPendingLocalToolApproval) {
            onPendingLocalToolApproval({
              kind: "set",
              pending: {
                threadId,
                toolCallId: toolCall.toolCallId,
                toolName,
                originVaultMode: requestOrigin.vaultMode,
                originUserId: requestOrigin.userId,
                originVaultCacheKey: requestOrigin.vaultCacheKey,
                input: toolCall.input,
                reason: deferral.reason ?? "Approval required",
                detail: describePendingLocalToolApproval(
                  toolName,
                  toolCall.input,
                ),
              },
            });
          } else {
            addToolOutput({
              state: "output-error",
              tool: toolName,
              toolCallId: toolCall.toolCallId,
              errorText:
                deferral.reason ??
                "This vault action requires approval but no approval UI is available",
            });
          }
          return;
        }

        addToolOutput({
          state: "output-error",
          tool: toolName,
          toolCallId: toolCall.toolCallId,
          errorText:
            deferral.reason ??
            "This vault action requires approval but could not be deferred safely",
        });
        return;
      }

      if (!tryClaimToolCallExecution(toolCall.toolCallId)) {
        return;
      }

      const approved = toolCallHasApprovedApproval(messages, toolCall.toolCallId);
      const preMutationContent = isVaultToolMutation(toolName)
        ? await capturePreMutationContent(
            userId,
            toolName,
            toolCall.input,
            storage,
          )
        : null;
      const preMutationRef = isVaultToolMutation(toolName)
        ? await capturePreMutationRevisionRef(
            userId,
            toolName,
            toolCall.input,
            storage,
          )
        : { beforeRevisionId: null, noteId: null };
      const approvalStatus = approved ? "approved" : "not_required";
      const editReason =
        (toolCall.input as { reason?: string }).reason ?? "Agent edit";

      const retrieval = readVaultRetrievalSettings();

      const output = await runVaultToolWithPermissions({
        toolName,
        userId,
        storage,
        input: stripToolCallOrigin(toolCall.input),
        policy: permissionPolicy,
        disclosure: contextDisclosure,
        approved,
        embeddingsEnabled: retrieval.localEmbeddingsEnabled,
        toolContext: { knownRevisions },
      });

      if (isVaultToolMutation(toolName)) {
        const affectedPaths = vaultToolAffectedPaths(
          toolName,
          toolCall.input,
          output,
        );
        void revalidateVaultCachesForPaths(vaultCacheKey, affectedPaths);
        onNotePathsUsed?.(affectedPaths);

        const postMutationContent = await capturePostMutationContent(
          userId,
          toolName,
          toolCall.input,
          output,
          storage,
        );
        const postMutationRef = await capturePostMutationRevisionRef(
          userId,
          toolName,
          toolCall.input,
          output,
          storage,
          preMutationRef.noteId,
        );
        await recordAgentEditAudit({
          userId,
          threadId,
          toolCallId: toolCall.toolCallId,
          toolName,
          input: toolCall.input,
          output,
          previousContent: preMutationContent,
          nextContent: postMutationContent,
          beforeRevisionId: preMutationRef.beforeRevisionId,
          afterRevisionId: postMutationRef.afterRevisionId,
          noteId: postMutationRef.noteId ?? preMutationRef.noteId,
          reason: editReason,
          approvalStatus,
        });
      } else if (toolName === "vault_read") {
        const path = (toolCall.input as { path?: string }).path;
        if (path) {
          onNotePathsUsed?.([path]);
        }
      } else if (toolName === "vault_search") {
        const results = (output as { results?: { path: string }[] }).results ?? [];
        const paths = new Set<string>();
        for (const result of results) {
          trackNotePathUsage(paths, result.path);
        }
        onNotePathsUsed?.([...paths]);
      }

      onPendingWriteApproval?.({
        kind: "clear",
        threadId,
        toolCallId: toolCall.toolCallId,
      });
      onPendingLocalToolApproval?.({
        kind: "clear",
        threadId,
        toolCallId: toolCall.toolCallId,
      });
      addToolOutput({
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        output,
      });
    } catch (error) {
      const message = clientVaultToolErrorMessage(error, "Local vault tool failed");
      if (isVaultToolMutation(toolName)) {
        try {
          await recordAgentEditAudit({
            userId,
            threadId,
            toolCallId: toolCall.toolCallId,
            toolName,
            input: toolCall.input,
            output: null,
            previousContent: null,
            nextContent: null,
            beforeRevisionId: null,
            afterRevisionId: null,
            noteId: null,
            reason:
              (toolCall.input as { reason?: string }).reason ?? "Agent edit",
            approvalStatus: "denied",
            executionError: message,
          });
        } catch {
          // Best-effort audit only
        }
      }
      addToolOutput({
        state: "output-error",
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        errorText: message,
      });
    }
  };
}

export async function executeApprovedLocalVaultTool(options: {
  userId: string;
  vaultCacheKey: string;
  threadId: string;
  toolCallId: string;
  toolName: import("@/lib/vault/vault-tool-names").VaultToolName;
  input: unknown;
  permissionPolicy: AgentPermissionPolicy;
  contextDisclosure: AgentContextDisclosure;
  addToolOutput: AddToolOutput;
  onNotePathsUsed?: (paths: string[]) => void;
}): Promise<void> {
  if (!tryClaimToolCallExecution(options.toolCallId)) {
    return;
  }

  const storage = getClientVaultStorage();
  const editReason =
    (options.input as { reason?: string }).reason ?? "Agent edit";

  try {
    const preMutationContent = isVaultToolMutation(options.toolName)
      ? await capturePreMutationContent(
          options.userId,
          options.toolName,
          options.input,
          storage,
        )
      : null;
    const preMutationRef = isVaultToolMutation(options.toolName)
      ? await capturePreMutationRevisionRef(
          options.userId,
          options.toolName,
          options.input,
          storage,
        )
      : { beforeRevisionId: null, noteId: null };

    const output = await runVaultToolWithPermissions({
      toolName: options.toolName,
      userId: options.userId,
      storage,
      input: stripToolCallOrigin(options.input),
      policy: options.permissionPolicy,
      disclosure: options.contextDisclosure,
      approved: true,
      toolContext: { knownRevisions: new Map() },
    });

    if (isVaultToolMutation(options.toolName)) {
      const affectedPaths = vaultToolAffectedPaths(
        options.toolName,
        options.input,
        output,
      );
      void revalidateVaultCachesForPaths(options.vaultCacheKey, affectedPaths);
      options.onNotePathsUsed?.(affectedPaths);
      const postMutationContent = await capturePostMutationContent(
        options.userId,
        options.toolName,
        options.input,
        output,
        storage,
      );
      const postMutationRef = await capturePostMutationRevisionRef(
        options.userId,
        options.toolName,
        options.input,
        output,
        storage,
        preMutationRef.noteId,
      );
      await recordAgentEditAudit({
        userId: options.userId,
        threadId: options.threadId,
        toolCallId: options.toolCallId,
        toolName: options.toolName,
        input: options.input,
        output,
        previousContent: preMutationContent,
        nextContent: postMutationContent,
        beforeRevisionId: preMutationRef.beforeRevisionId,
        afterRevisionId: postMutationRef.afterRevisionId,
        noteId: postMutationRef.noteId ?? preMutationRef.noteId,
        reason: editReason,
        approvalStatus: "approved",
      });
    }

    options.addToolOutput({
      tool: options.toolName,
      toolCallId: options.toolCallId,
      output,
    });
  } catch (error) {
    const message = clientVaultToolErrorMessage(
      error,
      "Approved local vault tool failed",
    );
    if (isVaultToolMutation(options.toolName)) {
      try {
        await recordAgentEditAudit({
          userId: options.userId,
          threadId: options.threadId,
          toolCallId: options.toolCallId,
          toolName: options.toolName,
          input: options.input,
          output: null,
          previousContent: null,
          nextContent: null,
          beforeRevisionId: null,
          afterRevisionId: null,
          noteId: null,
          reason: editReason,
          approvalStatus: "approved",
          executionError: message,
        });
      } catch {
        // Best-effort audit only
      }
    }
    options.addToolOutput({
      state: "output-error",
      tool: options.toolName,
      toolCallId: options.toolCallId,
      errorText: message,
    });
  }
}

function buildQuickDiff(before: string | null, after: string): string {
  const beforeLines = (before ?? "").split("\n").length;
  const afterLines = after.split("\n").length;
  return `${beforeLines} → ${afterLines} lines`;
}