import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { shouldAutoSubmitAgentContinuation } from "./agent-chat-continuation";
import {
  collectApprovedVaultToolsAwaitingOutput,
  collectDeniedVaultToolsAwaitingOutput,
} from "./local-tool-approval";
import { everyVaultToolCallHasTerminalOutput } from "./local-tool-call-lifecycle";
import { executeApprovedLocalVaultTool } from "./client-vault-tool-handler";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import {
  setAgentEditAuditStore,
  type AgentEditAuditIndexedDb,
} from "@/lib/vault/agent-audit-indexeddb";
import type { AgentEditAuditEntry } from "./agent-edit-audit";

type ScenarioStep =
  | { kind: "messages"; messages: UIMessage[] }
  | {
      kind: "executeApproved";
      userId: string;
      toolCallId: string;
      input: unknown;
      policy: typeof DEFAULT_AGENT_SETTINGS.policy;
    };

type Scenario = {
  name: string;
  vaultMode: "local" | "hosted";
  steps: ScenarioStep[];
  expectContinuation: boolean;
  expectAllTerminal: boolean;
};

const approvedDeleteAwaiting: UIMessage[] = [
  {
    id: "a1",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId: "del-1",
        state: "approval-responded",
        input: { path: "x.md", reason: "cleanup" },
        approval: { id: "ap1", approved: true },
      },
    ],
  },
];

const approvedDeleteWithOutput: UIMessage[] = [
  {
    id: "a2",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId: "del-2",
        state: "output-available",
        input: { path: "x.md", reason: "cleanup" },
        approval: { id: "ap2", approved: true },
        output: { success: true },
      },
    ],
  },
];

const deniedDeleteWithError: UIMessage[] = [
  {
    id: "a3",
    role: "assistant",
    parts: [
      {
        type: "tool-vault_delete",
        toolCallId: "del-3",
        state: "output-error",
        input: { path: "x.md", reason: "cleanup" },
        errorText: "Denied by user",
      },
    ],
  },
];

describe("local tool call lifecycle (table)", () => {
  const scenarios: Scenario[] = [
    {
      name: "local approved delete blocks continuation until output",
      vaultMode: "local",
      steps: [{ kind: "messages", messages: approvedDeleteAwaiting }],
      expectContinuation: false,
      expectAllTerminal: false,
    },
    {
      name: "local approved delete continues after terminal output",
      vaultMode: "local",
      steps: [{ kind: "messages", messages: approvedDeleteWithOutput }],
      expectContinuation: true,
      expectAllTerminal: true,
    },
    {
      name: "local denied delete continues with output-error",
      vaultMode: "local",
      steps: [{ kind: "messages", messages: deniedDeleteWithError }],
      expectContinuation: true,
      expectAllTerminal: true,
    },
    {
      name: "hosted approved delete may continue before server output",
      vaultMode: "hosted",
      steps: [{ kind: "messages", messages: approvedDeleteAwaiting }],
      expectContinuation: true,
      expectAllTerminal: false,
    },
  ];

  for (const scenario of scenarios) {
    it(scenario.name, () => {
      let messages: UIMessage[] = [];
      for (const step of scenario.steps) {
        if (step.kind === "messages") {
          messages = step.messages;
        }
      }
      expect(shouldAutoSubmitAgentContinuation(scenario.vaultMode, messages)).toBe(
        scenario.expectContinuation,
      );
      expect(everyVaultToolCallHasTerminalOutput(messages)).toBe(
        scenario.expectAllTerminal,
      );
      if (scenario.vaultMode === "local") {
        expect(collectApprovedVaultToolsAwaitingOutput(messages).length).toBe(
          scenario.expectContinuation ? 0 : 1,
        );
      }
    });
  }

  it("policy tightening on approved write emits output-error (terminal)", async () => {
    const auditRows: AgentEditAuditEntry[] = [];
    setAgentEditAuditStore({
      append: async (entry: AgentEditAuditEntry) => {
        auditRows.push(entry);
      },
      listForUser: async () => auditRows,
    } as unknown as AgentEditAuditIndexedDb);

    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
    const userId = "policy-tighten-user";
    await storage.write(userId, "locked.md", "one two three four five six seven");

    const outputs: { state?: string; errorText?: string }[] = [];
    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local:test",
      threadId: "thread-a",
      toolCallId: "write-locked",
      toolName: "vault_write",
      input: { path: "locked.md", content: "# x\n", reason: "r" },
      permissionPolicy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        allowUpdate: false,
      },
      contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    expect(outputs).toHaveLength(1);
    expect(outputs[0]?.state).toBe("output-error");
    expect(outputs[0]?.errorText).toBeDefined();
    expect(auditRows.at(-1)?.executionStatus).toBe("failed");

    setClientVaultStorage(null);
    setAgentEditAuditStore(null);
  });

  it("denied approval collector stays empty once output-error is recorded", () => {
    expect(collectDeniedVaultToolsAwaitingOutput(deniedDeleteWithError)).toHaveLength(0);
    expect(everyVaultToolCallHasTerminalOutput(deniedDeleteWithError)).toBe(true);
  });
});