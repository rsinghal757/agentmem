import { describe, expect, it, beforeEach } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  createClientVaultToolOnToolCall,
  executeApprovedLocalVaultTool,
} from "./client-vault-tool-handler";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";

class FailAtReadStorage extends InMemoryVaultStorage {
  constructor(private shouldFail: boolean) {
    super();
  }

  override async read(userId: string, filePath: string): Promise<string | null> {
    if (this.shouldFail) {
      throw new Error("Simulated IDB read rejection");
    }
    return super.read(userId, filePath);
  }

  /** Item 4: vault_read uses atomic `readNoteSnapshot`, not sequential `read`. */
  override async readNoteSnapshot(userId: string, path: string) {
    if (this.shouldFail) {
      throw new Error("Simulated IDB read rejection");
    }
    return super.readNoteSnapshot(userId, path);
  }
}

class FailAtDeleteStorage extends InMemoryVaultStorage {
  override async delete(userId: string, filePath: string): Promise<void> {
    void userId;
    void filePath;
    throw new Error("Simulated delete failure");
  }

  override async deleteWithExpectedRevision(): Promise<"deleted" | "conflict"> {
    throw new Error("Simulated delete failure");
  }
}

type FailureStep =
  | "onToolCall_delete_pre_read"
  | "onToolCall_deferral_check"
  | "executeApproved_pre_read"
  | "executeApproved_run";

const basePolicy = {
  ...DEFAULT_AGENT_SETTINGS.policy,
  allowDelete: true,
  requireApprovalForDelete: false,
};

describe("client vault tool handler failures emit terminal output-error", () => {
  beforeEach(() => {
    resetToolCallExecutionClaims();
  });

  const cases: {
    name: FailureStep;
    run: (outputs: { state?: string; errorText?: string }[]) => Promise<void>;
  }[] = [
    {
      name: "onToolCall_delete_pre_read",
      run: async (outputs) => {
        const userId = "fail-pre-read";
        const storage = new FailAtReadStorage(true);
        setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
        await storage.write(userId, "gone.md", "# x\n");

        const handler = createClientVaultToolOnToolCall({
          userId,
          vaultCacheKey: "local:test",
          threadId: "t1",
          getRequestVaultMode: () => "local",
          getMessages: () => [],
          getAgentSettings: () => DEFAULT_AGENT_SETTINGS,
          addToolOutput: (opts) => outputs.push(opts),
        });

        await handler({
          toolCall: {
            toolCallId: "del-fail",
            toolName: "vault_delete",
            input: { path: "gone.md", reason: "cleanup" },
          },
        } as Parameters<typeof handler>[0]);
        setClientVaultStorage(null);
      },
    },
    {
      name: "onToolCall_deferral_check",
      run: async (outputs) => {
        const userId = "fail-deferral";
        const storage = new FailAtReadStorage(true);
        setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

        const handler = createClientVaultToolOnToolCall({
          userId,
          vaultCacheKey: "local:test",
          threadId: "t2",
          getRequestVaultMode: () => "local",
          getMessages: () => [],
          getAgentSettings: () => DEFAULT_AGENT_SETTINGS,
          addToolOutput: (opts) => outputs.push(opts),
        });

        await handler({
          toolCall: {
            toolCallId: "read-fail",
            toolName: "vault_read",
            input: { path: "missing.md" },
          },
        } as Parameters<typeof handler>[0]);
        setClientVaultStorage(null);
      },
    },
    {
      name: "executeApproved_pre_read",
      run: async (outputs) => {
        const userId = "fail-approved-pre";
        const storage = new FailAtReadStorage(true);
        setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
        await storage.write(userId, "n.md", "# n\n");

        await executeApprovedLocalVaultTool({
          userId,
          vaultCacheKey: "local:test",
          threadId: "t3",
          toolCallId: "approved-del",
          toolName: "vault_delete",
          input: { path: "n.md", reason: "cleanup" },
          permissionPolicy: basePolicy,
          contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
          addToolOutput: (opts) => outputs.push(opts),
        });
        setClientVaultStorage(null);
      },
    },
    {
      name: "executeApproved_run",
      run: async (outputs) => {
        const userId = "fail-approved-run";
        const storage = new FailAtDeleteStorage();
        setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
        await storage.write(userId, "n.md", "# n\n");
        const head = await storage.getNoteHead(userId, "n.md");

        await executeApprovedLocalVaultTool({
          userId,
          vaultCacheKey: "local:test",
          threadId: "t4",
          toolCallId: "approved-del-2",
          toolName: "vault_delete",
          input: {
            path: "n.md",
            reason: "cleanup",
            expectedRevisionId: head?.currentRevisionId ?? null,
          },
          permissionPolicy: basePolicy,
          contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
          addToolOutput: (opts) => outputs.push(opts),
        });
        setClientVaultStorage(null);
      },
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, async () => {
      const outputs: { state?: string; errorText?: string }[] = [];
      await testCase.run(outputs);
      expect(outputs.length).toBeGreaterThanOrEqual(1);
      const last = outputs.at(-1);
      expect(last?.state).toBe("output-error");
      expect(last?.errorText).toContain("Simulated");
    });
  }
});