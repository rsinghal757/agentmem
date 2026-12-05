import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { collectNotePathsUsedSinceLastUserMessage } from "./collect-notes-used-from-messages";

describe("notes used derivation per thread turn", () => {
  it("only includes paths from the current user turn", () => {
    const messages: UIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "first question" }],
      },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_read",
            toolCallId: "r1",
            state: "output-available",
            input: { path: "old-turn.md" },
            output: { found: true, content: "x" },
          },
        ],
      },
      {
        id: "u2",
        role: "user",
        parts: [{ type: "text", text: "second question" }],
      },
      {
        id: "a2",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_read",
            toolCallId: "r2",
            state: "output-available",
            input: { path: "current-turn.md" },
            output: { found: true, content: "y" },
          },
        ],
      },
    ];

    expect(collectNotePathsUsedSinceLastUserMessage(messages)).toEqual([
      "current-turn.md",
    ]);
  });

  it("returns empty after thread cleared (no messages)", () => {
    expect(collectNotePathsUsedSinceLastUserMessage([])).toEqual([]);
  });
});