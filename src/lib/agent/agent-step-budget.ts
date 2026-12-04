import type { UIMessage } from "ai";

const DEFAULT_MAX_STEPS = 15;

export function getMaxAgentStepsPerTurn(): number {
  const raw =
    process.env.MAX_VAULT_STEPS ??
    process.env.NEXT_PUBLIC_MAX_VAULT_STEPS ??
    String(DEFAULT_MAX_STEPS);
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_STEPS;
}

/** Count agent loop steps in the current turn (assistant messages after the last user message). */
export function countAgentStepsSinceLastUserMessage(
  messages: UIMessage[],
): number {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }

  let steps = 0;
  for (let i = lastUserIndex + 1; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (part.type === "step-start") {
        steps += 1;
      }
    }
  }
  return steps;
}

export function isAgentStepBudgetExceeded(messages: UIMessage[]): boolean {
  return (
    countAgentStepsSinceLastUserMessage(messages) >= getMaxAgentStepsPerTurn()
  );
}

export function remainingAgentStepsForTurn(priorSteps: number): number {
  return Math.max(0, getMaxAgentStepsPerTurn() - priorSteps);
}

export function parsePriorAgentSteps(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.max(0, Math.floor(raw))
    : 0;
}

export function isPriorAgentStepsOverBudget(priorSteps: number): boolean {
  return priorSteps >= getMaxAgentStepsPerTurn();
}