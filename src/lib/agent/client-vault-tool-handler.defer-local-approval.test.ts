import { describe, expect, it, beforeEach } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";
import type { UIMessage } from "ai";

/** Regression: policy enabled delete approval after request started (needsApproval false on server). */
describe("deferred delete/link local approval prompts", () => {
  beforeEach(() => {
    resetToolCallExecutionClaims();
  });

  it("shows local approval instead of stalling when delete requires approval at execution time", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "defer-del-user";
    await storage.write(userId, "note.md", "# note\n");

    const pendingLocal: unknown[] = [];
    const outputs: unknown[] = [];

    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:defer",
      threadId: "thread-defer",
      getRequestVaultMode: () => "local",
      getMessages: () => [],
      getAgentSettings: () => ({
        ...DEFAULT_AGENT_SETTINGS,
        policy: {
          ...DEFAULT_AGENT_SETTINGS.policy,
          allowDelete: true,
          requireApprovalForDelete: true,
        },
      }),
      onPendingLocalToolApproval: (update) => {
        if (update.kind === "set") {
          pendingLocal.push(update.pending);
        }
      },
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "delete-deferred",
        toolName: "vault_delete",
        input: { path: "note.md", reason: "cleanup" },
      },
    } as Parameters<typeof handler>[0]);

    expect(pendingLocal).toHaveLength(1);
    expect(outputs).toHaveLength(0);
    expect(await storage.read(userId, "note.md")).toBe("# note\n");

    setClientVaultStorage(null);
  });

  it("errors when deferred approval UI hook is missing", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "defer-link-user";
    await storage.write(userId, "a.md", "# a\n");
    await storage.write(userId, "b.md", "# b\n");

    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:defer",
      threadId: "thread-defer",
      getRequestVaultMode: () => "local",
      getMessages: () => [],
      getAgentSettings: () => ({
        ...DEFAULT_AGENT_SETTINGS,
        policy: {
          ...DEFAULT_AGENT_SETTINGS.policy,
          allowLink: true,
          requireApprovalForLink: true,
        },
      }),
      addToolOutput: (opts) => outputs.push(opts),
    });

    await handler({
      toolCall: {
        toolCallId: "link-deferred",
        toolName: "vault_link",
        input: {
          fromPath: "a.md",
          toPath: "b.md",
          context: "related",
        },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(1);
    expect((outputs[0] as { errorText: string }).errorText).toContain("approval");

    setClientVaultStorage(null);
  });
});