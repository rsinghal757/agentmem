import { describe, expect, it } from "bun:test";
import { isToolUIPart, type UIMessage } from "ai";
import { shouldAutoSubmitAgentContinuation } from "./agent-chat-continuation";
import { deriveChatRequestVaultMode } from "./derive-chat-request-vault-mode";
import { withToolCallOrigin } from "./tool-call-origin";
import { pendingLocalToolApprovalStorageKey } from "./pending-local-tool-approval";
import type { PendingLocalToolApproval } from "./pending-local-tool-approval";

function sdkDeleteAwaitingApproval(toolCallId: string, withLocalOrigin: boolean): UIMessage {
  const input = withLocalOrigin
    ? withToolCallOrigin(
        { path: "note.md", reason: "cleanup" },
        { vaultMode: "local", userId: "u1", vaultCacheKey: "local:u1" },
      )
    : { path: "note.md", reason: "cleanup" };
  return {
    id: "assistant-1",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId,
        state: "approval-requested",
        input,
        approval: { id: "ap-sdk-1" },
      },
    ],
  };
}

describe("deriveChatRequestVaultMode", () => {
  it("uses embedded tool origin after history reload (SDK delete approval)", () => {
    const messages = [sdkDeleteAwaitingApproval("tc1", true)];
    expect(
      deriveChatRequestVaultMode(messages, { uiVaultMode: "local" }),
    ).toBe("local");
  });

  it("falls back to UI local mode when SDK approval lacks origin metadata", () => {
    const messages = [sdkDeleteAwaitingApproval("tc2", false)];
    expect(
      deriveChatRequestVaultMode(messages, { uiVaultMode: "local" }),
    ).toBe("local");
  });

  it("does not assume hosted when UI is local and pending map has origin", () => {
    const messages = [sdkDeleteAwaitingApproval("tc3", false)];
    const pending: PendingLocalToolApproval = {
      threadId: "t1",
      toolCallId: "other",
      toolName: "vault_delete",
      originVaultMode: "local",
      originUserId: "u1",
      originVaultCacheKey: "local:u1",
      input: {},
      reason: "r",
      detail: "x",
    };
    expect(
      deriveChatRequestVaultMode(messages, {
        uiVaultMode: "local",
        pendingLocalToolApprovals: {
          [pendingLocalToolApprovalStorageKey("t1", "other")]: pending,
        },
      }),
    ).toBe("local");
  });

  it("refresh-then-approve: derived local mode blocks hosted-style continuation", () => {
    const messages = [sdkDeleteAwaitingApproval("tc4", true)];
    const requestMode = deriveChatRequestVaultMode(messages, {
      uiVaultMode: "local",
      approvalId: "ap-sdk-1",
    });
    const originPart = messages[0]!.parts[0];
    if (!isToolUIPart(originPart)) {
      throw new Error("expected tool part");
    }
    const afterApprove: UIMessage[] = [
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "tc4",
            state: "approval-responded",
            input: originPart.input,
            approval: { id: "ap-sdk-1", approved: true },
          },
        ],
      },
    ];
    expect(requestMode).toBe("local");
    expect(shouldAutoSubmitAgentContinuation("hosted", afterApprove)).toBe(true);
    expect(shouldAutoSubmitAgentContinuation("local", afterApprove)).toBe(false);
  });

  it("hosted UI with no local signals stays hosted", () => {
    const messages: UIMessage[] = [
      {
        id: "u",
        role: "user",
        parts: [{ type: "text", text: "hi" }],
      },
    ];
    expect(
      deriveChatRequestVaultMode(messages, { uiVaultMode: "hosted" }),
    ).toBe("hosted");
  });
});