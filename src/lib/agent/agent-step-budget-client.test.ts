import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import {
  AGENT_MAX_STEPS_PER_TURN_HEADER,
} from "./agent-step-limit";
import {
  applyMaxAgentStepsFromPayload,
  applyMaxAgentStepsFromResponse,
  getClientMaxAgentStepsPerTurn,
  isClientAgentStepBudgetExceeded,
  resetClientMaxAgentStepsPerTurnForTests,
  setClientMaxAgentStepsPerTurn,
} from "./agent-step-budget-client";

function assistantWithSteps(stepCount: number): UIMessage {
  const parts: UIMessage["parts"] = [];
  for (let i = 0; i < stepCount; i += 1) {
    parts.push({ type: "step-start" });
  }
  return { id: "a", role: "assistant", parts };
}

describe("client agent step budget", () => {
  it("uses server-provided limit instead of the 15-step default", () => {
    resetClientMaxAgentStepsPerTurnForTests();
    expect(getClientMaxAgentStepsPerTurn()).toBe(15);

    setClientMaxAgentStepsPerTurn(30);
    const messages: UIMessage[] = [
      { id: "u", role: "user", parts: [{ type: "text", text: "go" }] },
      assistantWithSteps(16),
    ];
    expect(isClientAgentStepBudgetExceeded(messages)).toBe(false);

    const atCap: UIMessage[] = [
      { id: "u", role: "user", parts: [{ type: "text", text: "go" }] },
      assistantWithSteps(30),
    ];
    expect(isClientAgentStepBudgetExceeded(atCap)).toBe(true);
  });

  it("learns limit from chat response header and inference status payload", () => {
    resetClientMaxAgentStepsPerTurnForTests();
    applyMaxAgentStepsFromResponse(
      new Response(null, {
        headers: { [AGENT_MAX_STEPS_PER_TURN_HEADER]: "30" },
      }),
    );
    expect(getClientMaxAgentStepsPerTurn()).toBe(30);

    resetClientMaxAgentStepsPerTurnForTests();
    applyMaxAgentStepsFromPayload({ maxAgentStepsPerTurn: 25 });
    expect(getClientMaxAgentStepsPerTurn()).toBe(25);
  });
});