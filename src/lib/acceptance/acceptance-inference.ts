import {
  MockLanguageModelV3,
  simulateReadableStream,
} from "ai/test";
import type { LanguageModel } from "ai";
import type {
  InferenceModelInfo,
  InferenceProvider,
} from "@/types/inference";

const ACCEPTANCE_PRIVACY = {
  noteContentLeavesDevice: true,
  retention: "unknown" as const,
  retentionSummary: "Acceptance stub — no remote model.",
  transportSummary: "In-process MockLanguageModelV3 for Wave 3 acceptance E2E only.",
};

type PromptMessage = {
  role?: string;
  content?: unknown;
};

/** LanguageModelV3CallOptions.prompt is LanguageModelV3Prompt = message[]. */
function asMessages(prompt: unknown): PromptMessage[] {
  if (Array.isArray(prompt)) return prompt as PromptMessage[];
  if (prompt && typeof prompt === "object") {
    const messages = (prompt as { messages?: unknown }).messages;
    if (Array.isArray(messages)) return messages as PromptMessage[];
  }
  return [];
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) {
        return String((part as { text: unknown }).text ?? "");
      }
      return "";
    })
    .join(" ");
}

function lastUserText(prompt: unknown): string {
  const messages = asMessages(prompt);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    return contentToText(msg.content);
  }
  return "";
}

/** True when the *current* user turn already has tool results (not prior turns). */
function hasToolResultsForLatestTurn(prompt: unknown): boolean {
  const messages = asMessages(prompt);
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return false;

  return messages.slice(lastUserIdx + 1).some((msg) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.role === "tool") return true;
    if (!Array.isArray(msg.content)) return false;
    return msg.content.some(
      (part) =>
        part &&
        typeof part === "object" &&
        ((part as { type?: string }).type === "tool-result" ||
          (part as { type?: string }).type === "tool-approval-response"),
    );
  });
}

function wantsWrite(userText: string): boolean {
  const lower = userText.toLowerCase();
  return (
    lower.includes("create") ||
    lower.includes("write a note") ||
    lower.includes("update a note") ||
    lower.includes("atomic note") ||
    lower.includes("add a note") ||
    lower.includes("update")
  );
}

function lastToolName(prompt: unknown): string | null {
  const messages = asMessages(prompt);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    if (msg.role === "tool" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part && typeof part === "object" && "toolName" in part) {
          return String((part as { toolName: unknown }).toolName ?? "") || null;
        }
      }
    }
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (let j = msg.content.length - 1; j >= 0; j -= 1) {
        const part = msg.content[j];
        if (
          part &&
          typeof part === "object" &&
          (part as { type?: string }).type === "tool-call" &&
          "toolName" in part
        ) {
          return String((part as { toolName: unknown }).toolName ?? "") || null;
        }
      }
    }
  }
  return null;
}

function decideAction(
  userText: string,
  withToolResults: boolean,
  prompt?: unknown,
): "answer" | "read" | "write" {
  if (withToolResults) {
    // After vault_read for a write intent, proceed to vault_write so CAS has a revision.
    if (wantsWrite(userText) && lastToolName(prompt) === "vault_read") {
      return "write";
    }
    return "answer";
  }
  if (wantsWrite(userText)) {
    // Read first so knownRevisions can satisfy expectedRevisionId on update.
    return "read";
  }
  if (
    userText.toLowerCase().includes("question") ||
    userText.toLowerCase().includes("what") ||
    userText.toLowerCase().includes("about") ||
    userText.toLowerCase().includes("summar") ||
    userText.toLowerCase().includes("ask")
  ) {
    return "read";
  }
  return "answer";
}

function answerForUserText(userText: string): string {
  const lower = userText.toLowerCase();
  if (
    lower.includes("create") ||
    lower.includes("atomic note") ||
    lower.includes("write a note") ||
    lower.includes("add a note") ||
    lower.includes("update")
  ) {
    return "Updated ideas/smoke.md with an Acceptance stub atomic note. (acceptance stub)";
  }
  return "Based on your selected knowledge, the vault notes cover the smoke ideas topic. (acceptance stub)";
}

/** Exported for unit tests — latest-turn tool-result scoping. */
export const acceptanceInferenceTestUtils = {
  lastUserText,
  hasToolResultsForLatestTurn,
  decideAction,
  answerForUserText,
  asMessages,
  wantsWrite,
  lastToolName,
};

const STUB_USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: 20,
    text: 20,
    reasoning: undefined,
  },
};

function streamTextAnswer(text: string) {
  return {
    stream: simulateReadableStream({
      chunkDelayInMs: 0,
      initialDelayInMs: 0,
      chunks: [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t0" },
        { type: "text-delta", id: "t0", delta: text },
        { type: "text-end", id: "t0" },
        {
          type: "finish",
          finishReason: { unified: "stop" as const, raw: undefined },
          usage: STUB_USAGE,
        },
      ],
    }),
  };
}

function streamToolCall(toolName: string, toolCallId: string, input: unknown) {
  // LanguageModelV3ToolCall.input must be a JSON-encoded string.
  const inputJson = JSON.stringify(input);
  return {
    stream: simulateReadableStream({
      chunkDelayInMs: 0,
      initialDelayInMs: 0,
      chunks: [
        { type: "stream-start", warnings: [] },
        {
          type: "tool-input-start",
          id: toolCallId,
          toolName,
        },
        {
          type: "tool-input-delta",
          id: toolCallId,
          delta: inputJson,
        },
        { type: "tool-input-end", id: toolCallId },
        {
          type: "tool-call",
          toolCallId,
          toolName,
          input: inputJson,
        },
        {
          type: "finish",
          finishReason: { unified: "tool-calls" as const, raw: undefined },
          usage: STUB_USAGE,
        },
      ],
    }),
  };
}

/**
 * Deterministic stub LLM for acceptance E2E: answers questions after a vault_read,
 * and creates notes via vault_write. Never calls a remote network.
 */
export class AcceptanceInferenceProvider implements InferenceProvider {
  readonly id = "acceptance";
  readonly displayName = "Acceptance stub (E2E)";
  readonly privacyClass = "local" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  isAvailable(): boolean {
    return true;
  }

  getProviderPrivacy() {
    return ACCEPTANCE_PRIVACY;
  }

  getDefaultModelId(): string {
    return "acceptance-stub-v1";
  }

  async listModels(): Promise<InferenceModelInfo[]> {
    return [
      {
        id: this.getDefaultModelId(),
        name: "Acceptance stub",
        tools: true,
        privacy: {
          noteContentLeavesDevice: false,
          confidentialCompute: true,
          retention: "documented",
        },
      },
    ];
  }

  createLanguageModel(_modelId: string): LanguageModel {
    // MockLanguageModelV3 stream chunk typing is stricter than simulateReadableStream inference.
    const model = new MockLanguageModelV3({
      provider: "acceptance",
      modelId: this.getDefaultModelId(),
      doGenerate: async () => ({
        content: [{ type: "text", text: "Acceptance stub generate." }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: STUB_USAGE,
        warnings: [],
      }),
      doStream: (async ({ prompt }: { prompt: unknown }) => {
        const userText = lastUserText(prompt);
        const withTools = hasToolResultsForLatestTurn(prompt);
        const action = decideAction(userText, withTools, prompt);

        if (action === "write") {
          // Update an existing note so audit rows include beforeRevisionId and
          // settings → Recent agent edits can expose Undo (restore previous).
          return streamToolCall("vault_write", "acceptance-write-1", {
            path: "ideas/smoke.md",
            content:
              "---\ntitle: Smoke\ntags: [ideas, acceptance]\ntype: concept\ncreated: 2026-12-12\nupdated: 2026-12-12\n---\n\n# Smoke\n\nLinks [[other]] and talks about quantum notes.\n\nAcceptance stub update for undo coverage.\n",
            reason: "Acceptance E2E atomic update",
          });
        }

        if (action === "read") {
          return streamToolCall(
            "vault_read",
            wantsWrite(userText) ? "acceptance-read-before-write" : "acceptance-read-1",
            {
              path: "ideas/smoke.md",
            },
          );
        }

        return streamTextAnswer(answerForUserText(userText));
      }) as MockLanguageModelV3["doStream"],
    });
    return model as unknown as LanguageModel;
  }
}
