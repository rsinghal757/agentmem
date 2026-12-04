import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";

import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";

let liveSettings = { ...DEFAULT_AGENT_SETTINGS };

const baseHandlerOptions = {
  vaultCacheKey: "local:test",
  threadId: "thread-1",
  getMessages: () => [],
  getAgentSettings: () => liveSettings,
};

describe("createClientVaultToolOnToolCall", () => {
  it("executes vault_read against client storage and returns output", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

    const userId = "client-handler-user";
    await storage.write(userId, "note.md", "# Hi\n");

    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId,
      getRequestVaultMode: () => "local",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-1",
        toolName: "vault_read",
        input: { path: "note.md" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toEqual(
      expect.objectContaining({
        tool: "vault_read",
        toolCallId: "call-1",
        output: expect.objectContaining({ found: true }),
      }),
    );

    setClientVaultStorage(null);
  });

  it("returns error when user is not signed in", async () => {
    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId: null,
      getRequestVaultMode: () => "local",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-2",
        toolName: "vault_write",
        input: { path: "x.md", content: "# x", reason: "t" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs[0]).toEqual(
      expect.objectContaining({
        state: "output-error",
        errorText: expect.stringContaining("Sign in"),
      }),
    );
  });

  it("does not execute when the in-flight request started in hosted mode", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "hosted-turn";
    await storage.write(userId, "secret.md", "LOCAL ONLY");

    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId,
      getRequestVaultMode: () => "hosted",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-hosted",
        toolName: "vault_read",
        input: { path: "secret.md" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(0);
    setClientVaultStorage(null);
  });

  it("skips provider-executed tool calls", async () => {
    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId: "u1",
      getRequestVaultMode: () => "local",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-srv",
        toolName: "vault_write",
        providerExecuted: true,
        input: { path: "x.md", content: "#", reason: "r" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(0);
  });

  it("records search result paths for notes-used strip", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "search-notes-user";
    await storage.write(userId, "alpha.md", "# Alpha topic\n");
    await storage.write(userId, "beta.md", "# Beta also alpha\n");

    const usedPaths: string[][] = [];
    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId,
      getRequestVaultMode: () => "local",
      onNotePathsUsed: (paths) => {
        usedPaths.push(paths);
      },
      addToolOutput: () => {},
    });

    await handler({
      toolCall: {
        toolCallId: "search-1",
        toolName: "vault_search",
        input: { query: "alpha", mode: "fulltext", limit: 5 },
      },
    } as Parameters<typeof handler>[0]);

    expect(usedPaths.length).toBeGreaterThan(0);
    const flat = usedPaths.flat();
    expect(flat.length).toBeGreaterThan(0);
    expect(flat.some((path) => path.endsWith(".md"))).toBe(true);

    setClientVaultStorage(null);
  });
});