import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { collectNotePathsUsedSinceLastUserMessage } from "./collect-notes-used-from-messages";

describe("collectNotePathsUsedSinceLastUserMessage", () => {
  it("collects hosted tool outputs from the current turn", () => {
    const messages: UIMessage[] = [
      {
        id: "user-1",
        role: "user",
        parts: [{ type: "text", text: "Find notes" }],
      },
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_search",
            toolCallId: "search-hosted",
            state: "output-available",
            input: { query: "alpha", mode: "fulltext", limit: 3 },
            output: {
              results: [{ path: "projects/public/alpha.md", snippet: "alpha" }],
              count: 1,
            },
          },
          {
            type: "tool-vault_read",
            toolCallId: "read-hosted",
            state: "output-available",
            input: { path: "projects/public/beta.md" },
            output: { found: true, path: "projects/public/beta.md", content: "x" },
          },
        ],
      },
    ];

    const paths = collectNotePathsUsedSinceLastUserMessage(messages);
    expect(paths).toContain("projects/public/alpha.md");
    expect(paths).toContain("projects/public/beta.md");
  });
});