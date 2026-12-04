import type { UIMessage } from "ai";
import {
  DEFAULT_MAX_AGENT_STEPS_PER_TURN,
  parseMaxAgentStepsLimit,
} from "./agent-step-limit";

/** Authoritative step cap for server-side agent loops (reads `MAX_VAULT_STEPS`). */
export function getServerMaxAgentStepsPerTurn(): number {
  const parsed = parseMaxAgentStepsLimit(process.env.MAX_VAULT_STEPS);
  return parsed ?? DEFAULT_MAX_AGENT_STEPS_PER_TURN;
}

/** @deprecated Prefer {@link getServerMaxAgentStepsPerTurn} on the server. */
export function getMaxAgentStepsPerTurn(): number {
  return getServerMaxAgentStepsPerTurn();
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

export function isAgentStepBudgetExceeded(
  messages: UIMessage[],
  maxStepsPerTurn: number = getServerMaxAgentStepsPerTurn(),
): boolean {
  return countAgentStepsSinceLastUserMessage(messages) >= maxStepsPerTurn;
}

export function remainingAgentStepsForTurn(
  priorSteps: number,
  maxStepsPerTurn: number = getServerMaxAgentStepsPerTurn(),
): number {
  return Math.max(0, maxStepsPerTurn - priorSteps);
}

export function parsePriorAgentSteps(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.max(0, Math.floor(raw))
    : 0;
}

export function isPriorAgentStepsOverBudget(
  priorSteps: number,
  maxStepsPerTurn: number = getServerMaxAgentStepsPerTurn(),
): boolean {
  return priorSteps >= maxStepsPerTurn;
}