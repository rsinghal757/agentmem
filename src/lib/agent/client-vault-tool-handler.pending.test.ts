import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";

const baseHandlerOptions = {
  vaultCacheKey: "local:test",
  threadId: "thread-1",
  getMessages: () => [],
  permissionPolicy: {
    readScope: { kind: "vault" as const },
    allowCreate: true,
    allowUpdate: true,
    allowDelete: false,
    allowLink: true,
    requireApprovalForDelete: true,
    requireApprovalForWriteOnExisting: true,
    substantialNoteWordThreshold: 5,
    requireApprovalForLink: false,
  },
  contextDisclosure: {
    includeCoreMemory: true,
    excludedPathPrefixes: [],
    showNotesUsedInTurn: true,
  },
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
});