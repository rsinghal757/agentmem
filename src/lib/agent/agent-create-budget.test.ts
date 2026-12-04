import { describe, expect, it } from "bun:test";
import { remainingAgentStepsForTurn } from "./agent-step-budget";

describe("createAgent step budget inputs", () => {
  it("allows at least one loop step when prior steps are below max", () => {
    process.env.MAX_VAULT_STEPS = "15";
    expect(remainingAgentStepsForTurn(14)).toBe(1);
    delete process.env.MAX_VAULT_STEPS;
  });
});