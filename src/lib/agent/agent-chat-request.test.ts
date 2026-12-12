import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import {
  buildChatTransportRequestBody,
  priorAgentStepsForOutgoingRequest,
  resolveEffectivePriorAgentSteps,
} from "./agent-chat-request";

function user(text: string): UIMessage {
  return { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] };
}

function assistantWithSteps(stepCount: number): UIMessage {
  const parts: UIMessage["parts"] = [];
  for (let i = 0; i < stepCount; i += 1) {
    parts.push({ type: "step-start" });
    parts.push({ type: "text", text: `step ${i}` });
  }
  return { id: crypto.randomUUID(), role: "assistant", parts };
}

describe("agent chat request prior steps", () => {
  it("sends priorAgentSteps 0 when a new user message starts a turn after a 15-step reply", () => {
    const outgoing = [
      user("first question"),
      assistantWithSteps(15),
      user("second question"),
    ];
    expect(priorAgentStepsForOutgoingRequest(outgoing)).toBe(0);
    const body = buildChatTransportRequestBody({
      outgoingMessages: outgoing,
      threadId: "t1",
      vaultMode: "local",
      userId: "user-1",
      vaultCacheKey: "local:user-1:lk0",
    });
    expect(body.priorAgentSteps).toBe(0);
    expect(body.userId).toBe("user-1");
    expect(body.vaultCacheKey).toBe("local:user-1:lk0");
  });

  it("counts steps for tool-loop continuations within the same user turn", () => {
    const outgoing = [
      user("only question"),
      assistantWithSteps(3),
    ];
    expect(priorAgentStepsForOutgoingRequest(outgoing)).toBe(3);
  });

  it("server uses max of derived steps and client-reported steps", () => {
    process.env.MAX_VAULT_STEPS = "15";
    const messages = [user("q"), assistantWithSteps(15)];
    expect(resolveEffectivePriorAgentSteps(messages, 0)).toBe(15);
    expect(resolveEffectivePriorAgentSteps(messages, 15)).toBe(15);
    delete process.env.MAX_VAULT_STEPS;
  });
});