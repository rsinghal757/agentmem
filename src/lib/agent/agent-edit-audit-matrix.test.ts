import { describe, expect, it, beforeEach } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  setAgentEditAuditStore,
  type AgentEditAuditIndexedDb,
} from "@/lib/vault/agent-audit-indexeddb";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import {
  createClientVaultToolOnToolCall,
  executeApprovedLocalVaultTool,
} from "./client-vault-tool-handler";
import { recordAgentEditAudit } from "./record-agent-edit";
import { canUndoAgentEdit } from "./agent-edit-audit";
import { interpretVaultMutationOutput } from "./mutation-outcome";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";

class MemoryAgentEditAuditStore implements Pick<
  AgentEditAuditIndexedDb,
  "append" | "listForUser"
> {
  readonly entries: import("./agent-edit-audit").AgentEditAuditEntry[] = [];

  async append(
    entry: import("./agent-edit-audit").AgentEditAuditEntry,
  ): Promise<void> {
    this.entries.push(entry);
  }

  async listForUser(
    userId: string,
    limit = 50,
  ): Promise<import("./agent-edit-audit").AgentEditAuditEntry[]> {
    return this.entries
      .filter((row) => row.userId === userId)
      .slice(-limit)
      .reverse();
  }
}

class ThrowOnWriteStorage extends InMemoryVaultStorage {
  async write(): Promise<void> {
    throw new Error("disk full");
  }

  override async writeWithExpectedRevision(): Promise<"written" | "conflict"> {
    throw new Error("disk full");
  }
}

const userId = "audit-matrix-user";
const mutatingTools: VaultToolName[] = [
  "vault_write",
  "vault_delete",
  "vault_link",
];

type OutcomeCase = {
  name: string;
  setup?: (storage: InMemoryVaultStorage) => Promise<void>;
  tool: VaultToolName;
  input: unknown;
  policy?: typeof DEFAULT_AGENT_SETTINGS.policy;
  expectPersisted: boolean;
};

describe("agent edit audit mutation matrix", () => {
  const auditStore = new MemoryAgentEditAuditStore();

  beforeEach(() => {
    auditStore.entries.length = 0;
    setAgentEditAuditStore(auditStore as unknown as AgentEditAuditIndexedDb);
    resetToolCallExecutionClaims();
  });

  const outcomeCases: OutcomeCase[] = [
    {
      name: "write success",
      setup: async (s) => {
        await s.write(userId, "a.md", "before\n");
      },
      tool: "vault_write",
      input: { path: "a.md", content: "after\n", reason: "r" },
      expectPersisted: true,
    },
    {
      name: "write thrown failure",
      tool: "vault_write",
      input: { path: "new.md", content: "x\n", reason: "r" },
      expectPersisted: false,
    },
    {
      name: "delete success",
      setup: async (s) => {
        await s.write(userId, "del.md", "body\n");
      },
      tool: "vault_delete",
      input: { path: "del.md", reason: "cleanup" },
      expectPersisted: true,
    },
    {
      name: "delete not found",
      tool: "vault_delete",
      input: { path: "missing.md", reason: "cleanup" },
      expectPersisted: false,
    },
    {
      name: "link success",
      setup: async (s) => {
        await s.write(userId, "from.md", "# a\n");
        await s.write(userId, "to.md", "# b\n");
      },
      tool: "vault_link",
      input: { fromPath: "from.md", toPath: "to.md", context: "rel" },
      expectPersisted: true,
    },
    {
      name: "link missing source",
      setup: async (s) => {
        await s.write(userId, "to.md", "# b\n");
      },
      tool: "vault_link",
      input: { fromPath: "from.md", toPath: "to.md", context: "rel" },
      expectPersisted: false,
    },
  ];

  for (const outcome of outcomeCases) {
    for (const path of ["direct", "approved"] as const) {
      it(`${outcome.name} via ${path} path`, async () => {
        const useThrowStorage = outcome.name === "write thrown failure";
        const storage = useThrowStorage
          ? new ThrowOnWriteStorage()
          : new InMemoryVaultStorage();
        if (outcome.setup) {
          await outcome.setup(storage);
        }
        setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

        const policy = {
          ...DEFAULT_AGENT_SETTINGS.policy,
          allowDelete: true,
          allowLink: true,
          requireApprovalForDelete: false,
          requireApprovalForLink: false,
          requireApprovalForWriteOnExisting: false,
        };

        let input = outcome.input as Record<string, unknown>;
        if (
          outcome.tool === "vault_write" ||
          outcome.tool === "vault_delete"
        ) {
          const pathName = String(input.path ?? "");
          const head = await storage.getNoteHead(userId, pathName);
          input = {
            ...input,
            expectedRevisionId: head?.currentRevisionId ?? null,
          };
        } else if (outcome.tool === "vault_link") {
          const fromPath = String(input.fromPath ?? "");
          const head = await storage.getNoteHead(userId, fromPath);
          input = {
            ...input,
            expectedRevisionId: head?.currentRevisionId ?? null,
          };
        }

        if (path === "direct") {
          const handler = createClientVaultToolOnToolCall({
            userId,
            vaultCacheKey: "local:audit",
            threadId: "t-audit",
            getRequestVaultMode: () => "local",
            getMessages: () => [],
            getAgentSettings: () => ({
              ...DEFAULT_AGENT_SETTINGS,
              policy,
            }),
            addToolOutput: () => {},
          });
          await handler({
            toolCall: {
              toolCallId: `call-${outcome.tool}-${path}`,
              toolName: outcome.tool,
              input,
            },
          } as Parameters<typeof handler>[0]);
        } else {
          await executeApprovedLocalVaultTool({
            userId,
            vaultCacheKey: "local:audit",
            threadId: "t-audit",
            toolCallId: `call-${outcome.tool}-${path}`,
            toolName: outcome.tool,
            input,
            permissionPolicy: policy,
            contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
            addToolOutput: () => {},
          });
        }

        expect(auditStore.entries.length).toBeGreaterThan(0);
        const entry = auditStore.entries.at(-1)!;
        expect(entry.previousContent).toBeUndefined();
        expect(entry.nextContent).toBeUndefined();
        if (outcome.expectPersisted) {
          expect(entry.executionStatus).toBe("succeeded");
          expect(canUndoAgentEdit(entry)).toBe(
            entry.beforeRevisionId !== null,
          );
          expect(entry.afterRevisionId).toBeTruthy();
        } else {
          expect(entry.executionStatus).toBe("failed");
          expect(entry.afterRevisionId).toBeNull();
          expect(canUndoAgentEdit(entry)).toBe(false);
          expect(entry.diffSummary).not.toMatch(/^0 line/);
        }

        setClientVaultStorage(null);
      });
    }
  }

  it("permission denied records failed audit with no undo", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:audit",
      threadId: "t-deny",
      getRequestVaultMode: () => "local",
      getMessages: () => [],
      getAgentSettings: () => ({
        ...DEFAULT_AGENT_SETTINGS,
        policy: {
          ...DEFAULT_AGENT_SETTINGS.policy,
          readScope: { kind: "none" },
        },
      }),
      addToolOutput: () => {},
    });
    await handler({
      toolCall: {
        toolCallId: "deny-write",
        toolName: "vault_write",
        input: { path: "x.md", content: "# x\n", reason: "r" },
      },
    } as Parameters<typeof handler>[0]);

    const entry = auditStore.entries.at(-1);
    expect(entry?.executionStatus).toBe("failed");
    expect(canUndoAgentEdit(entry!)).toBe(false);

    setClientVaultStorage(null);
  });

  for (const tool of mutatingTools) {
    it(`interpretVaultMutationOutput handles ${tool} success false`, () => {
      const interpretation = interpretVaultMutationOutput(tool, {
        success: false,
        error: "nope",
        persisted: false,
      });
      expect(interpretation.persisted).toBe(false);
    });
  }

  it("recordAgentEditAudit leaves afterRevisionId null on returned write failure", async () => {
    const entry = await recordAgentEditAudit({
      userId,
      threadId: "t",
      toolCallId: "w-fail",
      toolName: "vault_write",
      input: { path: "p.md", content: "c", reason: "r" },
      output: {
        success: false,
        path: "p.md",
        persisted: false,
        error: "locked",
      },
      previousContent: "before\n",
      nextContent: null,
      beforeRevisionId: "rev-before",
      afterRevisionId: "rev-should-clear",
      noteId: "note-1",
      reason: "r",
      approvalStatus: "not_required",
    });
    expect(entry?.executionStatus).toBe("failed");
    expect(entry?.afterRevisionId).toBeNull();
    expect(entry?.previousContent).toBeUndefined();
    expect(entry?.nextContent).toBeUndefined();
    expect(canUndoAgentEdit(entry!)).toBe(false);
    expect(entry?.failureMessage).toContain("locked");
  });
});