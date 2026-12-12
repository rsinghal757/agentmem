import { describe, expect, test } from "bun:test";
import { acceptanceInferenceTestUtils } from "./acceptance-inference";

describe("acceptance inference latest-turn scoping", () => {
  test("parses LanguageModelV3Prompt arrays (not {messages})", () => {
    const prompt = [
      {
        role: "user",
        content: [{ type: "text", text: "Please create an atomic note summarizing acceptance." }],
      },
    ];
    expect(acceptanceInferenceTestUtils.lastUserText(prompt)).toMatch(/atomic note/i);
    expect(acceptanceInferenceTestUtils.hasToolResultsForLatestTurn(prompt)).toBe(false);
    // Write intents read first so CAS has a revision id.
    expect(
      acceptanceInferenceTestUtils.decideAction(
        acceptanceInferenceTestUtils.lastUserText(prompt),
        false,
        prompt,
      ),
    ).toBe("read");
  });

  test("after vault_read for a write intent, decideAction returns write", () => {
    const prompt = [
      {
        role: "user",
        content: [{ type: "text", text: "Please create an atomic note summarizing acceptance." }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "vault_read",
            toolCallId: "r1",
            input: "{}",
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "r1",
            toolName: "vault_read",
            output: { type: "text", value: "ok" },
          },
        ],
      },
    ];

    expect(acceptanceInferenceTestUtils.hasToolResultsForLatestTurn(prompt)).toBe(true);
    expect(acceptanceInferenceTestUtils.lastToolName(prompt)).toBe("vault_read");
    expect(
      acceptanceInferenceTestUtils.decideAction(
        acceptanceInferenceTestUtils.lastUserText(prompt),
        true,
        prompt,
      ),
    ).toBe("write");
  });

  test("after vault_write tool results, decideAction returns answer", () => {
    const prompt = [
      {
        role: "user",
        content: [{ type: "text", text: "Please create an atomic note summarizing acceptance." }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "vault_write",
            toolCallId: "w1",
            input: "{}",
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "w1",
            toolName: "vault_write",
            output: { type: "text", value: "created" },
          },
        ],
      },
    ];

    expect(
      acceptanceInferenceTestUtils.decideAction(
        acceptanceInferenceTestUtils.lastUserText(prompt),
        true,
        prompt,
      ),
    ).toBe("answer");
    expect(
      acceptanceInferenceTestUtils.answerForUserText(
        acceptanceInferenceTestUtils.lastUserText(prompt),
      ),
    ).toMatch(/smoke\.md/i);
  });
});
