import { NextResponse } from "next/server";
import { getServerMaxAgentStepsPerTurn } from "./agent-step-budget";
import { AGENT_MAX_STEPS_PER_TURN_HEADER } from "./agent-step-limit";

export function agentMaxStepsResponseFields(): {
  maxAgentStepsPerTurn: number;
} {
  return { maxAgentStepsPerTurn: getServerMaxAgentStepsPerTurn() };
}

export function agentMaxStepsResponseHeaders(): Record<string, string> {
  return {
    [AGENT_MAX_STEPS_PER_TURN_HEADER]: String(getServerMaxAgentStepsPerTurn()),
  };
}

export function withAgentMaxStepsHeaders(response: NextResponse): NextResponse {
  response.headers.set(
    AGENT_MAX_STEPS_PER_TURN_HEADER,
    String(getServerMaxAgentStepsPerTurn()),
  );
  return response;
}