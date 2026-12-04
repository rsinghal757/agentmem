import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import {
  countAgentStepsSinceLastUserMessage,
  isAgentStepBudgetExceeded,
  isPriorAgentStepsOverBudget,
  parsePriorAgentSteps,
  remainingAgentStepsForTurn,
} from "./agent-step-budget";

function msg(
  role: UIMessage["role"],
  parts: UIMessage["parts"],
): UIMessage {
  return { id: crypto.randomUUID(), role, parts };
}

describe("agent step budget", () => {
  it("counts step-start parts after the last user message", () => {
    const messages: UIMessage[] = [
      msg("user", [{ type: "text", text: "hi" }]),
      msg("assistant", [
        { type: "step-start" },
        { type: "text", text: "one" },
        { type: "step-start" },
        { type: "text", text: "two" },
      ]),
    ];
    expect(countAgentStepsSinceLastUserMessage(messages)).toBe(2);
  });

  it("ignores assistant steps before an earlier user turn", () => {
    const messages: UIMessage[] = [
      msg("user", [{ type: "text", text: "first" }]),
      msg("assistant", [{ type: "step-start" }, { type: "text", text: "old" }]),
      msg("user", [{ type: "text", text: "second" }]),
      msg("assistant", [{ type: "step-start" }, { type: "text", text: "new" }]),
    ];
    expect(countAgentStepsSinceLastUserMessage(messages)).toBe(1);
  });

  it("computes remaining steps for server stopWhen", () => {
    process.env.MAX_VAULT_STEPS = "5";
    expect(remainingAgentStepsForTurn(3)).toBe(2);
    expect(remainingAgentStepsForTurn(5)).toBe(0);
    delete process.env.MAX_VAULT_STEPS;
  });

  it("parses and rejects over-budget prior step counts for the API", () => {
    process.env.MAX_VAULT_STEPS = "10";
    expect(parsePriorAgentSteps("3")).toBe(0);
    expect(parsePriorAgentSteps(10)).toBe(10);
    expect(isPriorAgentStepsOverBudget(10)).toBe(true);
    expect(isPriorAgentStepsOverBudget(9)).toBe(false);
    delete process.env.MAX_VAULT_STEPS;
  });

  it("marks budget exceeded at the configured max", () => {
    process.env.MAX_VAULT_STEPS = "2";
    const messages: UIMessage[] = [
      msg("user", [{ type: "text", text: "go" }]),
      msg("assistant", [
        { type: "step-start" },
        { type: "step-start" },
      ]),
    ];
    expect(isAgentStepBudgetExceeded(messages)).toBe(true);
    delete process.env.MAX_VAULT_STEPS;
  });
});