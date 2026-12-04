import { describe, expect, it } from "bun:test";
import {
  isAgentChatStreamActive,
  resetAgentChatStreamLockForTests,
  setAgentChatStreamActive,
} from "./agent-chat-stream-lock";

describe("agent chat stream lock", () => {
  it("reflects whether a stream is active", () => {
    resetAgentChatStreamLockForTests();
    expect(isAgentChatStreamActive()).toBe(false);
    setAgentChatStreamActive(true);
    expect(isAgentChatStreamActive()).toBe(true);
    setAgentChatStreamActive(false);
    expect(isAgentChatStreamActive()).toBe(false);
  });
});