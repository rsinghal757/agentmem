import { isToolUIPart, type UIMessage } from "ai";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import type { VaultStorage } from "@/types/vault";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { vaultWriteInputSchema } from "@/lib/vault/vault-tool-schemas";
import { buildLineDiffSummary } from "./agent-edit-audit";
import type { PendingWriteApproval } from "./client-vault-tool-handler";
import { shouldDeferLocalVaultToolExecution } from "./local-tool-approval";
import { parseToolCallOrigin, stripToolCallOrigin } from "./tool-call-origin";

function toolPartHasTerminalOutput(part: {
  state?: string;
  output?: unknown;
  errorText?: string;
}): boolean {
  return (
    part.state === "output-available" ||
    part.state === "output-error" ||
    part.output !== undefined ||
    part.errorText !== undefined
  );
}

/** Restore local overwrite approval cards from persisted chat history (no writes). */
export async function reconstructPendingWriteApprovalsFromMessages(options: {
  messages: UIMessage[];
  threadId: string;
  userId: string;
  policy: AgentPermissionPolicy;
  storage: VaultStorage;
}): Promise<PendingWriteApproval[]> {
  const pending: PendingWriteApproval[] = [];

  for (const message of options.messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part) || part.type !== "tool-vault_write") {
        continue;
      }
      if (toolPartHasTerminalOutput(part)) {
        continue;
      }
      const bareInput = stripToolCallOrigin(part.input);
      const parsed = vaultWriteInputSchema.safeParse(bareInput);
      if (!parsed.success) {
        continue;
      }
      const deferral = await shouldDeferLocalVaultToolExecution({
        toolName: "vault_write",
        toolCallId: part.toolCallId,
        input: bareInput,
        messages: options.messages,
        policy: options.policy,
        userId: options.userId,
        storage: options.storage,
      });
      if (!deferral.defer) {
        continue;
      }
      const path = normalizeVaultPath(parsed.data.path);
      const previous = await options.storage.read(options.userId, path);
      const next = parsed.data.content;
      const origin = parseToolCallOrigin(part.input);
      let expectedRevisionId =
        parsed.data.expectedRevisionId !== undefined
          ? parsed.data.expectedRevisionId
          : null;
      if (
        parsed.data.expectedRevisionId === undefined &&
        isRevisionCapableStorage(options.storage)
      ) {
        const head = await options.storage.getNoteHead(options.userId, path);
        expectedRevisionId =
          head && !head.deleted ? head.currentRevisionId : null;
      }
      pending.push({
        threadId: options.threadId,
        toolCallId: part.toolCallId,
        originVaultMode: origin?.vaultMode ?? null,
        originUserId: origin?.userId ?? options.userId,
        originVaultCacheKey: origin?.vaultCacheKey ?? "",
        path,
        reason: parsed.data.reason ?? "Agent update",
        previousContent: previous,
        nextContent: next,
        diffSummary: buildLineDiffSummary(previous, next),
        expectedRevisionId,
      });
    }
  }

  return pending;
}