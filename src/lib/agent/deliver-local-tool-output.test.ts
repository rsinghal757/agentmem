/**
 * REPRO / regression: completing a local vault tool after switching threads must
 * still persist the terminal tool result onto the original thread's chat state.
 */
import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import {
  applyToolOutputToMessages,
  deliverLocalToolOutput,
} from "./deliver-local-tool-output";

function assistantWithPendingTool(toolCallId: string): UIMessage {
  return {
    id: "asst-1",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_write",
        toolCallId,
        state: "input-available",
        input: { path: "a.md", content: "x", reason: "test" },
      },
    ],
  } as UIMessage;
}

describe("deliverLocalToolOutput thread-switch (#78 follow-up)", () => {
  test("REPRO: live=false historically dropped output (no addToolOutput, no persist)", async () => {
    const outputs: unknown[] = [];
    const saved: Array<{ threadId: string; messages: UIMessage[] }> = [];
    const toolCallId = "tool-switch-1";
    const messages = [assistantWithPendingTool(toolCallId)];

    // Legacy AgentDock wrapper: if (!live()) return;
    const live = false;
    if (live) {
      outputs.push({ toolCallId, output: { ok: true } });
    }

    expect(outputs).toHaveLength(0);
    expect(saved).toHaveLength(0);
    expect(
      (messages[0]!.parts[0] as { state?: string }).state,
    ).toBe("input-available");
  });

  test("regression: applyToolOutputToMessages marks tool part terminal", () => {
    const toolCallId = "tool-apply-1";
    const updated = applyToolOutputToMessages(
      [assistantWithPendingTool(toolCallId)],
      {
        tool: "vault_write",
        toolCallId,
        output: { path: "a.md" },
      },
    );
    const part = updated[0]!.parts[0] as {
      state?: string;
      output?: unknown;
    };
    expect(part.state).toBe("output-available");
    expect(part.output).toEqual({ path: "a.md" });
  });

  test("regression: when live, deliverLocalToolOutput calls addToolOutput", async () => {
    const outputs: unknown[] = [];
    await deliverLocalToolOutput({
      live: true,
      args: {
        tool: "vault_write",
        toolCallId: "live-1",
        output: { ok: true },
      },
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
      stale: {
        threadId: "thread-a",
        messages: [assistantWithPendingTool("live-1")],
        saveMessages: async () => {
          throw new Error("should not persist when live");
        },
      },
    });
    expect(outputs).toHaveLength(1);
  });

  test("regression: when !live, deliverLocalToolOutput persists completed result to original thread", async () => {
    const outputs: unknown[] = [];
    const saved: Array<{ threadId: string; messages: UIMessage[] }> = [];
    const toolCallId = "stale-1";

    await deliverLocalToolOutput({
      live: false,
      args: {
        tool: "vault_write",
        toolCallId,
        output: { path: "a.md", ok: true },
      },
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
      stale: {
        threadId: "thread-original",
        messages: [assistantWithPendingTool(toolCallId)],
        saveMessages: async (threadId, messages) => {
          saved.push({ threadId, messages });
        },
      },
    });

    expect(outputs).toHaveLength(0);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.threadId).toBe("thread-original");
    const part = saved[0]!.messages[0]!.parts[0] as {
      state?: string;
      output?: unknown;
    };
    expect(part.state).toBe("output-available");
    expect(part.output).toEqual({ path: "a.md", ok: true });
  });

  test("regression: when !live, output-error is persisted", async () => {
    const saved: Array<{ messages: UIMessage[] }> = [];
    const toolCallId = "stale-err";
    await deliverLocalToolOutput({
      live: false,
      args: {
        state: "output-error",
        tool: "vault_write",
        toolCallId,
        errorText: "boom",
      },
      addToolOutput: () => {},
      stale: {
        threadId: "t",
        messages: [assistantWithPendingTool(toolCallId)],
        saveMessages: async (_threadId, messages) => {
          saved.push({ messages });
        },
      },
    });
    const part = saved[0]!.messages[0]!.parts[0] as {
      state?: string;
      errorText?: string;
    };
    expect(part.state).toBe("output-error");
    expect(part.errorText).toBe("boom");
  });
});
