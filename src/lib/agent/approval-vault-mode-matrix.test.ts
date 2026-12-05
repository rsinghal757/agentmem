import { describe, expect, it, beforeEach } from "bun:test";
import type { UIMessage } from "ai";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import {
  collectApprovedVaultToolsAwaitingOutput,
} from "./local-tool-approval";
import {
  executeApprovedLocalVaultTool,
} from "./client-vault-tool-handler";
import { reconstructPendingWriteApprovalsFromMessages } from "./reconstruct-pending-write-approvals";
import {
  AGENTMEM_TOOL_ORIGIN_KEY,
  canExecutePendingWriteApproval,
  makeToolCallOrigin,
  parseToolCallOrigin,
  resolveApprovedMutationExecution,
  stripToolCallOrigin,
  withToolCallOrigin,
} from "./tool-call-origin";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import { enrichMessagePartsWithToolOrigins } from "./enrich-tool-origins-for-persistence";
import { installMemoryAgentEditAuditStore } from "./test-memory-agent-audit-store";

const userId = "vault-mode-user";
const cacheKey = "local:matrix";

const mutationTools: VaultToolName[] = ["vault_write", "vault_delete", "vault_link"];

function toolInput(tool: VaultToolName): Record<string, unknown> {
  switch (tool) {
    case "vault_write":
      return { path: "note.md", content: "# next\n", reason: "r" };
    case "vault_delete":
      return { path: "note.md", reason: "cleanup" };
    case "vault_link":
      return {
        fromPath: "note.md",
        toPath: "other.md",
        context: "rel",
      };
    default:
      throw new Error(`unexpected tool ${tool satisfies VaultToolName}`);
  }
}

function approvedMessage(
  tool: VaultToolName,
  toolCallId: string,
  input: unknown,
): UIMessage {
  return {
    id: `msg-${toolCallId}`,
    role: "assistant",
    parts: [
      {
        type: `tool-${tool}`,
        toolCallId,
        state: "approval-responded",
        input,
        approval: { id: `ap-${toolCallId}`, approved: true },
      },
    ],
  };
}

type OriginSource = "live" | "restored";

type MatrixRow = {
  name: string;
  originMode: VaultPersistenceMode;
  approveMode: VaultPersistenceMode;
  originSource: OriginSource;
  tool: VaultToolName;
  expectLocalWrite: boolean;
};

async function tryRunApprovedLocalMutation(options: {
  tool: VaultToolName;
  toolCallId: string;
  input: unknown;
  approveMode: VaultPersistenceMode;
  registry?: Map<string, ReturnType<typeof makeToolCallOrigin>>;
}): Promise<
  | { ran: false; reason: string }
  | { ran: true }
> {
  const current = makeToolCallOrigin(options.approveMode, userId, cacheKey);
  const messages = [approvedMessage(options.tool, options.toolCallId, options.input)];
  const invocation = collectApprovedVaultToolsAwaitingOutput(messages)[0];
  if (!invocation) {
    return { ran: false, reason: "no awaiting invocation" };
  }
  const origin =
    parseToolCallOrigin(invocation.input) ??
    options.registry?.get(invocation.toolCallId) ??
    null;
  const resolution = resolveApprovedMutationExecution({
    origin,
    current,
    toolName: invocation.toolName,
  });
  if (resolution.action === "wait_hosted") {
    return { ran: false, reason: "wait_hosted" };
  }
  if (resolution.action === "refuse") {
    return { ran: false, reason: resolution.reason };
  }

  const storage = new InMemoryVaultStorage();
  setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
  await storage.write(userId, "note.md", "# before\n");
  await storage.write(userId, "other.md", "# other\n");

  const outputs: unknown[] = [];
  await executeApprovedLocalVaultTool({
    userId,
    vaultCacheKey: cacheKey,
    threadId: "thread-matrix",
    toolCallId: invocation.toolCallId,
    toolName: invocation.toolName,
    input: stripToolCallOrigin(invocation.input),
    permissionPolicy: DEFAULT_AGENT_SETTINGS.policy,
    contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
    addToolOutput: (o) => outputs.push(o),
  });
  setClientVaultStorage(null);
  return { ran: true };
}

describe("approval vault mode binding matrix", () => {
  beforeEach(() => {
    installMemoryAgentEditAuditStore();
    resetToolCallExecutionClaims();
  });

  const origins: VaultPersistenceMode[] = ["local", "hosted"];
  const approveModes: VaultPersistenceMode[] = ["local", "hosted"];
  const sources: OriginSource[] = ["live", "restored"];

  const rows: MatrixRow[] = [];
  for (const originMode of origins) {
    for (const approveMode of approveModes) {
      for (const originSource of sources) {
        for (const tool of mutationTools) {
          const switched = originMode !== approveMode;
          const expectLocalWrite =
            originMode === "local" &&
            approveMode === "local" &&
            originSource === "live";
          rows.push({
            name: `${originMode} origin / ${approveMode} approve / ${originSource} / ${tool}`,
            originMode,
            approveMode,
            originSource,
            tool,
            expectLocalWrite:
              originSource === "restored"
                ? false
                : originMode === "local" && approveMode === "local",
          });
        }
      }
    }
  }

  for (const row of rows) {
    it(row.name, async () => {
      const toolCallId = `tc-${row.tool}-${row.originMode}-${row.approveMode}-${row.originSource}`;
      const baseInput = toolInput(row.tool);
      const registry = new Map<string, ReturnType<typeof makeToolCallOrigin>>();
      let input: unknown = baseInput;

      if (row.originSource === "live") {
        const origin = makeToolCallOrigin(row.originMode, userId, cacheKey);
        input = withToolCallOrigin(baseInput, origin);
        registry.set(toolCallId, origin);
      }

      const result = await tryRunApprovedLocalMutation({
        tool: row.tool,
        toolCallId,
        input,
        approveMode: row.approveMode,
        registry,
      });

      if (row.expectLocalWrite) {
        expect(result.ran).toBe(true);
        return;
      }

      expect(result.ran).toBe(false);
      if (
        row.originSource === "live" &&
        row.originMode === "local" &&
        row.approveMode === "local"
      ) {
        throw new Error("unreachable");
      }
      if (
        row.originSource === "live" &&
        row.originMode === "hosted" &&
        row.approveMode === "local"
      ) {
        const storage = new InMemoryVaultStorage();
        await storage.write(userId, "note.md", "# before\n");
        const before = await storage.read(userId, "note.md");
        expect(before).toBe("# before\n");
      }
      if (!result.ran) {
        if (row.originSource === "restored") {
          expect(result.reason).toContain("vault mode metadata");
        } else if (row.originMode !== row.approveMode) {
          expect(result.reason).toContain("expired");
        }
      }
    });
  }

  it("hosted pending overwrite cannot approve against local session", () => {
    const check = canExecutePendingWriteApproval(
      {
        originVaultMode: "hosted",
        originUserId: userId,
        originVaultCacheKey: "hosted:matrix",
      },
      makeToolCallOrigin("local", userId, cacheKey),
    );
    expect(check.ok).toBe(false);
  });

  it("restored history without mode metadata is non-executable", async () => {
    const storage = new InMemoryVaultStorage();
    const substantial = "one two three four five six seven";
    await storage.write(userId, "note.md", substantial);
    const restored = await reconstructPendingWriteApprovalsFromMessages({
      messages: [
        {
          id: "a",
          role: "assistant",
          parts: [
            {
              type: "tool-vault_write",
              toolCallId: "w1",
              state: "input-available",
              input: { path: "note.md", content: "# x\n", reason: "u" },
            },
          ],
        },
      ],
      threadId: "t",
      userId,
      policy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        requireApprovalForWriteOnExisting: true,
        substantialNoteWordThreshold: 5,
      },
      storage,
    });
    expect(restored[0]?.originVaultMode).toBeNull();
    const check = canExecutePendingWriteApproval(
      restored[0]!,
      makeToolCallOrigin("local", userId, cacheKey),
    );
    expect(check.ok).toBe(false);
  });

  it("enrich persistence embeds origin for later restore", () => {
    const origin = makeToolCallOrigin("local", userId, cacheKey);
    const registry = new Map([["call-1", origin]]);
    const message: UIMessage = {
      id: "m1",
      role: "assistant",
      parts: [
        {
          type: "tool-vault_delete",
          toolCallId: "call-1",
          state: "approval-responded",
          input: { path: "note.md", reason: "r" },
          approval: { id: "a1", approved: true },
        },
      ],
    };
    const enriched = enrichMessagePartsWithToolOrigins(message, registry);
    const part = enriched.parts[0];
    expect(part && "input" in part).toBe(true);
    const parsed = parseToolCallOrigin(
      (part as { input: unknown }).input,
    );
    expect(parsed?.vaultMode).toBe("local");
    expect(
      (part as { input: Record<string, unknown> }).input[
        AGENTMEM_TOOL_ORIGIN_KEY
      ],
    ).toBeDefined();
  });
});