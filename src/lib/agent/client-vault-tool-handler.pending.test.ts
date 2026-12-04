import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";

import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";

const baseHandlerOptions = {
  vaultCacheKey: "local:test",
  threadId: "thread-1",
  getMessages: () => [],
  getAgentSettings: () => ({
    ...DEFAULT_AGENT_SETTINGS,
    policy: {
      ...DEFAULT_AGENT_SETTINGS.policy,
      requireApprovalForWriteOnExisting: true,
      substantialNoteWordThreshold: 5,
    },
  }),
};

describe("pending write approvals keyed by toolCallId", () => {
  it("does not clear a different pending write when another tool finishes", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "pending-user";
    const substantial = "one two three four five six seven";
    await storage.write(userId, "a.md", substantial);
    await storage.write(userId, "b.md", substantial);

    const pending: Record<string, unknown> = {};
    const addToolOutput = () => {};

    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId,
      getRequestVaultMode: () => "local",
      onPendingWriteApproval: (update) => {
        if (update.kind === "set") {
          pending[update.pending.toolCallId] = update.pending;
        } else {
          delete pending[update.toolCallId];
        }
      },
      addToolOutput,
    });

    await handler({
      toolCall: {
        toolCallId: "write-a",
        toolName: "vault_write",
        input: { path: "a.md", content: "# a\n", reason: "r" },
      },
    } as Parameters<typeof handler>[0]);

    await handler({
      toolCall: {
        toolCallId: "write-b",
        toolName: "vault_write",
        input: { path: "b.md", content: "# b\n", reason: "r" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pending["write-a"]).toBeDefined();
    expect(pending["write-b"]).toBeDefined();

    await handler({
      toolCall: {
        toolCallId: "read-1",
        toolName: "vault_read",
        input: { path: "a.md" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pending["write-a"]).toBeDefined();
    expect(pending["write-b"]).toBeDefined();

    setClientVaultStorage(null);
  });

  it("shows approval card for empty-string overwrite on substantial note", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "empty-write-user";
    const substantial = "one two three four five six seven";
    await storage.write(userId, "clear-me.md", substantial);

    const pending: Record<string, unknown> = {};
    const outputs: unknown[] = [];

    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      userId,
      getRequestVaultMode: () => "local",
      onPendingWriteApproval: (update) => {
        if (update.kind === "set") {
          pending[update.pending.toolCallId] = update.pending;
        }
      },
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "write-empty",
        toolName: "vault_write",
        input: { path: "clear-me.md", content: "", reason: "wipe" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pending["write-empty"]).toBeDefined();
    expect(outputs).toHaveLength(0);

    setClientVaultStorage(null);
  });

  it("scopes pending writes to thread id in storage keys", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "thread-pending-user";
    const substantial = "one two three four five six seven";
    await storage.write(userId, "note.md", substantial);

    const pending: Record<string, { threadId: string; toolCallId: string }> = {};

    const handler = createClientVaultToolOnToolCall({
      ...baseHandlerOptions,
      threadId: "thread-origin",
      userId,
      getRequestVaultMode: () => "local",
      onPendingWriteApproval: (update) => {
        if (update.kind === "set") {
          const key = `${update.pending.threadId}::${update.pending.toolCallId}`;
          pending[key] = update.pending;
        }
      },
      addToolOutput: () => {},
    });

    await handler({
      toolCall: {
        toolCallId: "write-thread",
        toolName: "vault_write",
        input: { path: "note.md", content: "# v\n", reason: "r" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pending["thread-origin::write-thread"]).toBeDefined();
    expect(pending["thread-other::write-thread"]).toBeUndefined();

    setClientVaultStorage(null);
  });
});