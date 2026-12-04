import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { shouldAutoSubmitLocalToolContinuation } from "./local-tool-continuation";
import {
  resetClientMaxAgentStepsPerTurnForTests,
  setClientMaxAgentStepsPerTurn,
} from "./agent-step-budget-client";

describe("shouldAutoSubmitLocalToolContinuation", () => {
  it("never auto-submits for hosted request mode", () => {
    const messages: UIMessage[] = [
      { id: "1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    expect(shouldAutoSubmitLocalToolContinuation("hosted", messages)).toBe(false);
  });

  it("blocks auto-submit when step budget is exhausted", () => {
    resetClientMaxAgentStepsPerTurnForTests();
    setClientMaxAgentStepsPerTurn(1);
    const messages: UIMessage[] = [
      { id: "1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "2",
        role: "assistant",
        parts: [{ type: "step-start" }],
      },
    ];
    expect(shouldAutoSubmitLocalToolContinuation("local", messages)).toBe(false);
    resetClientMaxAgentStepsPerTurnForTests();
  });
});