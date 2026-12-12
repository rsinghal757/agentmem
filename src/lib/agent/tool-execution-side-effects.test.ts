import { describe, expect, it, beforeEach } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import {
  executeApprovedLocalVaultTool,
  createClientVaultToolOnToolCall,
} from "./client-vault-tool-handler";
import {
  installMemoryAgentEditAuditStore,
  MemoryAgentEditAuditStore,
} from "./test-memory-agent-audit-store";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";

const userId = "side-effect-user";

describe("tool execution side-effect failures", () => {
  beforeEach(() => {
    resetToolCallExecutionClaims();
  });

  it("audit append failure does not block successful mutation output (approved path)", async () => {
    installMemoryAgentEditAuditStore(
      new MemoryAgentEditAuditStore({
        appendImpl: async () => {
          throw new Error("quota exceeded");
        },
      }),
    );

    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "note.md", "before\n");
    const head = await storage.getNoteHead(userId, "note.md");
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

    const outputs: unknown[] = [];
    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local:fx",
      threadId: "t",
      toolCallId: "audit-fail-approved",
      toolName: "vault_write",
      input: {
        path: "note.md",
        content: "after\n",
        reason: "r",
        expectedRevisionId: head?.currentRevisionId ?? null,
      },
      permissionPolicy: DEFAULT_AGENT_SETTINGS.policy,
      contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      addToolOutput: (opts) => outputs.push(opts),
    });

    expect(outputs).toHaveLength(1);
    expect((outputs[0] as { output?: { success?: boolean } }).output?.success).toBe(
      true,
    );
    expect(await storage.read(userId, "note.md")).toBe("after\n");

    setClientVaultStorage(null);
  });

  it("audit append failure does not block successful mutation output (direct path)", async () => {
    installMemoryAgentEditAuditStore(
      new MemoryAgentEditAuditStore({
        appendImpl: async () => {
          throw new Error("quota exceeded");
        },
      }),
    );

    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "note.md", "before\n");
    const head = await storage.getNoteHead(userId, "note.md");
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:fx",
      threadId: "t",
      getRequestVaultMode: () => "local",
      getMessages: () => [],
      getAgentSettings: () => DEFAULT_AGENT_SETTINGS,
      addToolOutput: (opts) => outputs.push(opts),
    });

    await handler({
      toolCall: {
        toolCallId: "audit-fail-direct",
        toolName: "vault_write",
        input: {
          path: "note.md",
          content: "after\n",
          reason: "r",
          expectedRevisionId: head?.currentRevisionId ?? null,
        },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(1);
    expect((outputs[0] as { output?: { success?: boolean } }).output?.success).toBe(
      true,
    );

    setClientVaultStorage(null);
  });
});