"use client";

import type { UIMessage } from "ai";
import {
  AGENT_MAX_STEPS_PER_TURN_HEADER,
  DEFAULT_MAX_AGENT_STEPS_PER_TURN,
  parseMaxAgentStepsLimit,
} from "./agent-step-limit";
import { countAgentStepsSinceLastUserMessage } from "./agent-step-budget";

let serverProvidedMaxStepsPerTurn: number | null = null;

export function getClientMaxAgentStepsPerTurn(): number {
  if (serverProvidedMaxStepsPerTurn != null) {
    return serverProvidedMaxStepsPerTurn;
  }
  const fromPublicBuild = parseMaxAgentStepsLimit(
    process.env.NEXT_PUBLIC_MAX_VAULT_STEPS,
  );
  return fromPublicBuild ?? DEFAULT_MAX_AGENT_STEPS_PER_TURN;
}

export function setClientMaxAgentStepsPerTurn(limit: number): void {
  const parsed = parseMaxAgentStepsLimit(limit);
  if (parsed == null) {
    return;
  }
  serverProvidedMaxStepsPerTurn = parsed;
}

export function resetClientMaxAgentStepsPerTurnForTests(): void {
  serverProvidedMaxStepsPerTurn = null;
}

export function applyMaxAgentStepsFromResponse(response: Response): void {
  const headerValue = response.headers.get(AGENT_MAX_STEPS_PER_TURN_HEADER);
  const parsed = parseMaxAgentStepsLimit(headerValue);
  if (parsed != null) {
    setClientMaxAgentStepsPerTurn(parsed);
  }
}

export function applyMaxAgentStepsFromPayload(payload: unknown): void {
  if (!payload || typeof payload !== "object") {
    return;
  }
  const raw = (payload as { maxAgentStepsPerTurn?: unknown }).maxAgentStepsPerTurn;
  const parsed = parseMaxAgentStepsLimit(raw);
  if (parsed != null) {
    setClientMaxAgentStepsPerTurn(parsed);
  }
}

export function isClientAgentStepBudgetExceeded(messages: UIMessage[]): boolean {
  return (
    countAgentStepsSinceLastUserMessage(messages) >=
    getClientMaxAgentStepsPerTurn()
  );
}