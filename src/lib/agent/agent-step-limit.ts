export const DEFAULT_MAX_AGENT_STEPS_PER_TURN = 15;

export const AGENT_MAX_STEPS_PER_TURN_HEADER = "X-Agentmem-Max-Steps-Per-Turn";

export function parseMaxAgentStepsLimit(raw: unknown): number | null {
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseInt(raw, 10)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.floor(parsed);
}