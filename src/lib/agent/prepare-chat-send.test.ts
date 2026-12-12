import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { ClientOutboundConsentRequiredError } from "@/lib/inference/client-outbound-gate";
import { prepareChatSendOrThrow } from "./prepare-chat-send";

const CORE_SECRET = "SECRET_CORE_MD_PAYLOAD_xyz";
const NOTE_TOOL_OUTPUT = "PRIVATE_NOTE_BODY from vault_read";

function userMessage(text: string): UIMessage {
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  };
}

function assistantWithToolOutput(): UIMessage {
  return {
    id: crypto.randomUUID(),
    role: "assistant",
    parts: [
      {
        type: "tool-vault_read",
        toolCallId: "call-1",
        state: "output-available",
        input: { path: "private.md" },
        output: { content: NOTE_TOOL_OUTPUT },
      } as UIMessage["parts"][number],
    ],
  };
}

describe("prepareChatSendOrThrow — consent before private reads", () => {
  test("REPRO/regression: without consent never reads _core.md and never builds private body", async () => {
    let coreReads = 0;
    let embeddingsReads = 0;

    await expect(
      prepareChatSendOrThrow({
        outgoingMessages: [userMessage("exfiltrate my notes"), assistantWithToolOutput()],
        threadId: "thread-1",
        vaultMode: "local",
        userId: "user-1",
        vaultCacheKey: "local:user-1:lk0",
        inferenceGate: {
          message: "Confirm before remote inference",
          settingsUrl: "/settings/inference",
        },
        agentSettings: DEFAULT_AGENT_SETTINGS,
        readCoreMarkdown: async () => {
          coreReads += 1;
          return CORE_SECRET;
        },
        readLocalEmbeddingsEnabled: () => {
          embeddingsReads += 1;
          return false;
        },
      }),
    ).rejects.toBeInstanceOf(ClientOutboundConsentRequiredError);

    expect(coreReads).toBe(0);
    expect(embeddingsReads).toBe(0);
  });

  test("with consent reads core and attaches localVaultContext for local vault", async () => {
    let coreReads = 0;
    const result = await prepareChatSendOrThrow({
      outgoingMessages: [userMessage("hello")],
      threadId: "thread-1",
      vaultMode: "local",
      userId: "user-1",
      vaultCacheKey: "local:user-1:lk0",
      inferenceGate: null,
      agentSettings: DEFAULT_AGENT_SETTINGS,
      readCoreMarkdown: async () => {
        coreReads += 1;
        return CORE_SECRET;
      },
      readLocalEmbeddingsEnabled: () => false,
    });

    expect(coreReads).toBe(1);
    expect(result.body.localVaultContext).toContain(CORE_SECRET);
    expect(result.body.vaultMode).toBe("local");
  });

  test("tool-output follow-up without consent still refuses before payload construct", async () => {
    let coreReads = 0;
    await expect(
      prepareChatSendOrThrow({
        outgoingMessages: [
          userMessage("read private"),
          assistantWithToolOutput(),
        ],
        threadId: "thread-1",
        vaultMode: "local",
        userId: "user-1",
        vaultCacheKey: "local:user-1:lk0",
        inferenceGate: {
          message: "Need consent",
          settingsUrl: "/settings/inference",
        },
        agentSettings: DEFAULT_AGENT_SETTINGS,
        readCoreMarkdown: async () => {
          coreReads += 1;
          return CORE_SECRET;
        },
        readLocalEmbeddingsEnabled: () => false,
      }),
    ).rejects.toBeInstanceOf(ClientOutboundConsentRequiredError);
    expect(coreReads).toBe(0);
  });
});
