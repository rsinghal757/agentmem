import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { shouldAutoSubmitAgentContinuation } from "./agent-chat-continuation";

describe("shouldAutoSubmitAgentContinuation", () => {
  it("does not continue local chat until approved tools have outputs", () => {
    const messages: UIMessage[] = [
      {
        id: "assistant-local-pending",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "call-del-local",
            state: "approval-responded",
            input: { path: "x.md", reason: "cleanup" },
            approval: { id: "appr-local", approved: true },
          },
        ],
      },
    ];
    expect(shouldAutoSubmitAgentContinuation("local", messages)).toBe(false);
    expect(shouldAutoSubmitAgentContinuation("hosted", messages)).toBe(true);
  });

  it("continues hosted chat after approval responses", () => {
    const messages: UIMessage[] = [
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "call-del",
            state: "approval-responded",
            input: { path: "x.md", reason: "cleanup" },
            approval: { id: "appr-1", approved: true },
          },
        ],
      },
    ];
    expect(shouldAutoSubmitAgentContinuation("hosted", messages)).toBe(true);
  });

  it("continues local chat after denied approval once outputs are filled", () => {
    const messages: UIMessage[] = [
      {
        id: "assistant-2",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_delete",
            toolCallId: "call-del-2",
            state: "output-error",
            input: { path: "x.md", reason: "cleanup" },
            errorText: "Denied by user",
          },
        ],
      },
    ];
    expect(shouldAutoSubmitAgentContinuation("local", messages)).toBe(true);
  });
});