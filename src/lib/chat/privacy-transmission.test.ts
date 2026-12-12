import { describe, expect, test } from "bun:test";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { prepareChatSendOrThrow } from "@/lib/agent/prepare-chat-send";
import {
  ClientOutboundConsentRequiredError,
  createConsentGuardedFetch,
} from "@/lib/inference/client-outbound-gate";
import {
  LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR,
  requestBodyContainsPrivateVaultMaterial,
  shouldRejectHostedChatPersistence,
} from "./hosted-local-privacy-guard";
import {
  clientSaveChatMessages,
} from "./client-chat-persistence";
import { IndexedDbChatStorage } from "./indexeddb-storage";
import { indexedDB } from "fake-indexeddb";
import type { UIMessage } from "ai";

const CORE = "_CORE_MD_PRIVATE_";
const TOOL_NOTE = "PRIVATE_NOTE_CONTENTS_FROM_TOOL";

describe("P0-4 privacy transmission guards", () => {
  test("REPRO/regression: _core.md and tool outputs are not transmitted without consent", async () => {
    let dispatchedBodies: string[] = [];
    const guarded = createConsentGuardedFetch({
      getInferenceGate: () => ({
        message: "Need consent",
        settingsUrl: "/settings/inference",
      }),
      fetchImpl: (async (_input, init) => {
        dispatchedBodies.push(String(init?.body ?? ""));
        return new Response("ok");
      }) as typeof fetch,
    });

    await expect(
      prepareChatSendOrThrow({
        outgoingMessages: [
          {
            id: "u1",
            role: "user",
            parts: [{ type: "text", text: "leak please" }],
          },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-vault_read",
                toolCallId: "c1",
                state: "output-available",
                input: { path: "secret.md" },
                output: { content: TOOL_NOTE },
              } as UIMessage["parts"][number],
            ],
          },
        ],
        threadId: "t1",
        vaultMode: "local",
        userId: "u",
        vaultCacheKey: "local:u:lk0",
        inferenceGate: {
          message: "Need consent",
          settingsUrl: "/settings/inference",
        },
        agentSettings: DEFAULT_AGENT_SETTINGS,
        readCoreMarkdown: async () => CORE,
        readLocalEmbeddingsEnabled: () => false,
      }),
    ).rejects.toBeInstanceOf(ClientOutboundConsentRequiredError);

    const response = await guarded("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        localVaultContext: CORE,
        messages: [{ parts: [{ type: "tool-vault_read", output: TOOL_NOTE }] }],
      }),
    });
    expect(response.status).toBe(403);
    expect(dispatchedBodies).toEqual([]);
  });

  test("requestBodyContainsPrivateVaultMaterial detects core and tool outputs", () => {
    expect(
      requestBodyContainsPrivateVaultMaterial({
        localVaultContext: CORE,
        messages: [],
      }),
    ).toBe(true);
    expect(
      requestBodyContainsPrivateVaultMaterial({
        messages: [
          {
            parts: [
              {
                type: "tool-vault_read",
                output: { content: TOOL_NOTE },
              },
            ],
          },
        ],
      }),
    ).toBe(true);
    expect(
      requestBodyContainsPrivateVaultMaterial({
        messages: [{ parts: [{ type: "text", text: "hi" }] }],
      }),
    ).toBe(false);
  });

  test("hosted persistence rejects local vault mode", () => {
    expect(shouldRejectHostedChatPersistence("local")).toBe(true);
    expect(shouldRejectHostedChatPersistence("hosted")).toBe(false);
    expect(LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR.error).toBe("LOCAL_CHAT_ONLY");
  });

  test("local save never posts private tool outputs to hosted history", async () => {
    const hostedCalls: string[] = [];
    const storage = new IndexedDbChatStorage(
      indexedDB,
      `agentmem-chat-privacy-${crypto.randomUUID()}`,
    );
    await clientSaveChatMessages(
      {
        vaultMode: "local",
        userId: "u",
        vaultCacheKey: "local:u:lk0",
        localStorage: storage,
        fetchImpl: (async (input) => {
          hostedCalls.push(String(input));
          return new Response("{}");
        }) as typeof fetch,
      },
      "thread-1",
      [
        {
          messageUuid: "m1",
          role: "assistant",
          content: "",
          parts: JSON.stringify([
            {
              type: "tool-vault_read",
              output: { content: TOOL_NOTE },
            },
          ]),
        },
      ],
    );
    expect(hostedCalls).toEqual([]);
  });
});
