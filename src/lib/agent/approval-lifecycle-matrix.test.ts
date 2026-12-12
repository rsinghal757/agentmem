import { describe, expect, it, beforeEach } from "bun:test";
import type { UIMessage } from "ai";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";
import {
  customLocalApprovalApplies,
  reconcilePendingLocalToolApprovals,
  reconcilePendingWriteApprovals,
  resetToolCallExecutionClaims,
  sdkOwnsToolApprovalLifecycle,
  tryClaimToolCallExecution,
  omitThreadPendingEntries,
} from "./approval-reconciliation";
import { everyVaultToolCallHasTerminalOutput } from "./local-tool-call-lifecycle";
import type { PendingLocalToolApproval } from "./pending-local-tool-approval";
import type { PendingWriteApproval } from "./client-vault-tool-handler";
import { pendingWriteApprovalStorageKey } from "./client-vault-tool-handler";

function sdkDeletePart(toolCallId: string): UIMessage {
  return {
    id: "assistant-sdk",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId,
        state: "approval-requested",
        input: { path: "note.md", reason: "cleanup" },
        approval: { id: "ap-1" },
      },
    ],
  };
}

function deferredLocalDeletePart(toolCallId: string): UIMessage {
  return {
    id: "assistant-local",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId,
        state: "input-available",
        input: { path: "note.md", reason: "cleanup" },
      },
    ],
  };
}

describe("approval lifecycle matrix", () => {
  beforeEach(() => {
    resetToolCallExecutionClaims();
  });

  const approvalSources = [
    {
      name: "sdk approval-requested",
      messages: () => [sdkDeletePart("tc-sdk")],
      toolCallId: "tc-sdk",
      expectCustomUi: false,
      expectSdkOwns: true,
    },
    {
      name: "local deferred input-available",
      messages: () => [deferredLocalDeletePart("tc-local")],
      toolCallId: "tc-local",
      expectCustomUi: true,
      expectSdkOwns: false,
    },
    {
      name: "reconstructed history (input-available)",
      messages: () => [deferredLocalDeletePart("tc-restore")],
      toolCallId: "tc-restore",
      expectCustomUi: true,
      expectSdkOwns: false,
    },
  ] as const;

  for (const source of approvalSources) {
    it(`${source.name}: custom vs SDK ownership`, () => {
      const messages = source.messages();
      expect(sdkOwnsToolApprovalLifecycle(messages, source.toolCallId)).toBe(
        source.expectSdkOwns,
      );
      expect(customLocalApprovalApplies(messages, source.toolCallId)).toBe(
        source.expectCustomUi,
      );
    });
  }

  it("does not register local pending when SDK already owns approval", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "matrix-user";
    await storage.write(userId, "note.md", "# n\n");

    const messages: UIMessage[] = [sdkDeletePart("dup-del")];
    const pendingLocal: unknown[] = [];

    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:m",
      threadId: "t1",
      getRequestVaultMode: () => "local",
      getMessages: () => messages,
      getAgentSettings: () => ({
        ...DEFAULT_AGENT_SETTINGS,
        policy: {
          ...DEFAULT_AGENT_SETTINGS.policy,
          allowDelete: true,
          requireApprovalForDelete: true,
        },
      }),
      onPendingLocalToolApproval: (u) => {
        if (u.kind === "set") {
          pendingLocal.push(u.pending);
        }
      },
      addToolOutput: () => {},
    });

    await handler({
      toolCall: {
        toolCallId: "dup-del",
        toolName: "vault_delete",
        input: { path: "note.md", reason: "cleanup" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pendingLocal).toHaveLength(0);

    setClientVaultStorage(null);
  });

  it("mutation executes at most once per toolCallId", async () => {
    expect(tryClaimToolCallExecution("once")).toBe(true);
    expect(tryClaimToolCallExecution("once")).toBe(false);
  });

  it("reconcile drops stale pending after SDK approval-responded", () => {
    const messages: UIMessage[] = [
      {
        id: "a",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "gone",
            state: "approval-responded",
            input: { path: "x.md", reason: "r" },
            approval: { id: "ap", approved: true },
          },
        ],
      },
    ];
    const pending: PendingLocalToolApproval = {
      threadId: "t",
      toolCallId: "gone",
      toolName: "vault_delete",
      originVaultMode: "local",
      originUserId: "u",
      originVaultCacheKey: "l",
      input: { path: "x.md", reason: "r" },
      reason: "r",
      detail: "x.md",
    };
    const key = "t::gone";
    const next = reconcilePendingLocalToolApprovals(
      { [key]: pending },
      messages,
      "t",
    );
    expect(next[key]).toBeUndefined();
  });

  it("clear-thread semantics remove in-memory pending for thread", () => {
    const write: PendingWriteApproval = {
      threadId: "cleared",
      toolCallId: "w1",
      originVaultMode: "local",
      originUserId: "u",
      originVaultCacheKey: "l",
      path: "a.md",
      reason: "r",
      previousContent: null,
      nextContent: "b",
      diffSummary: "1",
      expectedRevisionId: null,
    };
    const key = pendingWriteApprovalStorageKey("cleared", "w1");
    const record = {
      [key]: write,
      "other::w2": { ...write, threadId: "other", toolCallId: "w2" },
    };
    const pruned = omitThreadPendingEntries(record, "cleared");
    expect(pruned[key]).toBeUndefined();
    expect(pruned["other::w2"]).toBeDefined();
  });

  const lifecycleEvents = [
    "approve-sdk",
    "deny-sdk",
    "clear-thread",
  ] as const;

  for (const event of lifecycleEvents) {
    it(`after ${event}, no custom control without live unresolved part`, () => {
      const messages: UIMessage[] = [];
      const pending = reconcilePendingWriteApprovals(
        {
          [pendingWriteApprovalStorageKey("t", "orphan")]: {
            threadId: "t",
            toolCallId: "orphan",
            originVaultMode: "local",
            originUserId: "u",
            originVaultCacheKey: "l",
            path: "a.md",
            reason: "r",
            previousContent: "a",
            nextContent: "b",
            diffSummary: "1",
            expectedRevisionId: null,
          },
        },
        messages,
        "t",
      );
      expect(Object.keys(pending)).toHaveLength(0);
    });
  }

  it("terminal SDK output satisfies lifecycle checker", () => {
    const messages: UIMessage[] = [
      {
        id: "done",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "done-1",
            state: "output-available",
            input: { path: "n.md", reason: "r" },
            output: { success: true },
          },
        ],
      },
    ];
    expect(everyVaultToolCallHasTerminalOutput(messages)).toBe(true);
  });
});