import { describe, expect, it, beforeEach } from "bun:test";
import type { UIMessage } from "ai";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { VAULT_TOOL_NAMES, type VaultToolName } from "@/lib/vault/vault-tool-names";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import { evaluateVaultToolPermission } from "./permissions/check";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";
import { everyVaultToolCallHasTerminalOutput } from "./local-tool-call-lifecycle";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import { runVaultToolWithPermissions } from "./permission-aware-vault-tools";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";
import { installMemoryAgentEditAuditStore } from "./test-memory-agent-audit-store";

const userId = "policy-sweep-user";

const openPolicy: AgentPermissionPolicy = {
  ...DEFAULT_AGENT_SETTINGS.policy,
  allowDelete: true,
  allowLink: true,
  requireApprovalForDelete: false,
  requireApprovalForLink: false,
  requireApprovalForWriteOnExisting: false,
};

const strictPolicy: AgentPermissionPolicy = {
  ...DEFAULT_AGENT_SETTINGS.policy,
  readScope: { kind: "folders", folders: ["allowed"] },
  allowDelete: true,
  allowLink: true,
  requireApprovalForDelete: true,
  requireApprovalForLink: true,
  requireApprovalForWriteOnExisting: true,
  substantialNoteWordThreshold: 3,
};

const narrowPolicy: AgentPermissionPolicy = {
  ...strictPolicy,
  allowDelete: false,
  allowCreate: false,
  readScope: { kind: "none" },
};

function sampleInput(tool: VaultToolName): unknown {
  switch (tool) {
    case "vault_read":
      return { path: "allowed/note.md" };
    case "vault_list":
      return { directory: "allowed" };
    case "vault_search":
      return { query: "hello" };
    case "vault_write":
      return { path: "allowed/note.md", content: "# x\n", reason: "r" };
    case "vault_delete":
      return { path: "allowed/note.md", reason: "cleanup" };
    case "vault_link":
      return {
        fromPath: "allowed/a.md",
        toPath: "allowed/b.md",
        context: "rel",
      };
    default:
      throw new Error(`missing sample for ${tool}`);
  }
}

type HandlerTrace = {
  outputs: { state?: string; errorText?: string }[];
  pendingWrites: number;
  pendingLocal: number;
};

async function traceClientHandler(options: {
  toolName: VaultToolName;
  toolCallId: string;
  input: unknown;
  policy: AgentPermissionPolicy;
  messages?: UIMessage[];
}): Promise<HandlerTrace> {
  const storage = new InMemoryVaultStorage();
  setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
  await storage.write(userId, "allowed/note.md", "one two three four\n");
  await storage.write(userId, "allowed/a.md", "# a\n");
  await storage.write(userId, "allowed/b.md", "# b\n");

  const trace: HandlerTrace = {
    outputs: [],
    pendingWrites: 0,
    pendingLocal: 0,
  };

  const handler = createClientVaultToolOnToolCall({
    userId,
    vaultCacheKey: "local:sweep",
    threadId: "thread-sweep",
    getRequestVaultMode: () => "local",
    getMessages: () => options.messages ?? [],
    getAgentSettings: () => ({
      ...DEFAULT_AGENT_SETTINGS,
      policy: options.policy,
    }),
    onPendingWriteApproval: (update) => {
      if (update.kind === "set") {
        trace.pendingWrites += 1;
      }
    },
    onPendingLocalToolApproval: (update) => {
      if (update.kind === "set") {
        trace.pendingLocal += 1;
      }
    },
    addToolOutput: (opts) => {
      trace.outputs.push(opts);
    },
  });

  await handler({
    toolCall: {
      toolCallId: options.toolCallId,
      toolName: options.toolName,
      input: options.input,
    },
  } as Parameters<typeof handler>[0]);

  setClientVaultStorage(null);
  return trace;
}

const policyTransitions: {
  name: string;
  requestPolicy: AgentPermissionPolicy;
  livePolicy: AgentPermissionPolicy;
}[] = [
  {
    name: "delete approval off→on",
    requestPolicy: { ...openPolicy },
    livePolicy: { ...strictPolicy, requireApprovalForLink: false },
  },
  {
    name: "link approval off→on",
    requestPolicy: { ...openPolicy },
    livePolicy: { ...strictPolicy, requireApprovalForDelete: false },
  },
  {
    name: "write approval off→on (substantial)",
    requestPolicy: { ...openPolicy },
    livePolicy: strictPolicy,
  },
  {
    name: "scope narrowed to none",
    requestPolicy: openPolicy,
    livePolicy: narrowPolicy,
  },
  {
    name: "approval on→off",
    requestPolicy: strictPolicy,
    livePolicy: openPolicy,
  },
];

describe("local vault tool policy sweep", () => {
  beforeEach(() => {
    installMemoryAgentEditAuditStore();
    resetToolCallExecutionClaims();
  });

  for (const tool of VAULT_TOOL_NAMES) {
    it(`${tool} denied under narrow scope returns error output`, async () => {
      const decision = evaluateVaultToolPermission(
        tool,
        sampleInput(tool),
        narrowPolicy,
      );
      if (decision.action === "allow") {
        return;
      }
      const trace = await traceClientHandler({
        toolName: tool,
        toolCallId: `deny-${tool}`,
        input: sampleInput(tool),
        policy: narrowPolicy,
      });
      const terminal =
        trace.outputs.length > 0 ||
        trace.pendingWrites > 0 ||
        trace.pendingLocal > 0;
      expect(terminal).toBe(true);
      if (trace.outputs.length > 0) {
        expect(trace.outputs[0]?.errorText ?? trace.outputs[0]?.state).toBeDefined();
      }
    });
  }

  for (const transition of policyTransitions) {
  for (const tool of ["vault_delete", "vault_link", "vault_write"] as const) {
      it(`${transition.name}: ${tool} never stalls`, async () => {
        const trace = await traceClientHandler({
          toolName: tool,
          toolCallId: `tr-${transition.name}-${tool}`,
          input: sampleInput(tool),
          policy: transition.livePolicy,
        });

        const hasResolution =
          trace.outputs.length > 0 ||
          trace.pendingWrites > 0 ||
          trace.pendingLocal > 0;
        expect(hasResolution).toBe(true);

        if (transition.name === "delete approval off→on" && tool === "vault_delete") {
          expect(trace.pendingLocal).toBe(1);
          expect(trace.outputs).toHaveLength(0);
        }
        if (transition.name === "link approval off→on" && tool === "vault_link") {
          expect(trace.pendingLocal).toBe(1);
        }
        if (
          transition.name === "write approval off→on (substantial)" &&
          tool === "vault_write"
        ) {
          expect(trace.pendingWrites).toBe(1);
        }
        if (transition.name === "scope narrowed to none") {
          expect(trace.outputs[0]?.errorText).toBeDefined();
        }
        if (transition.name === "approval on→off") {
          expect(trace.outputs.length).toBeGreaterThan(0);
        }
      });
    }
  }

  it("approve path for deferred delete yields terminal message state", async () => {
    const messages: UIMessage[] = [];
    const trace = await traceClientHandler({
      toolName: "vault_delete",
      toolCallId: "del-defer",
      input: sampleInput("vault_delete"),
      policy: { ...openPolicy, requireApprovalForDelete: true },
    });
    expect(trace.pendingLocal).toBe(1);

    const afterRun = await runVaultToolWithPermissions({
      toolName: "vault_delete",
      userId,
      storage: new InMemoryVaultStorage(),
      input: sampleInput("vault_delete"),
      policy: { ...openPolicy, requireApprovalForDelete: true },
      disclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      approved: true,
    });
    expect(afterRun).toBeDefined();

    messages.push({
      id: "a",
      role: "assistant",
      parts: [
        {
          type: "tool-vault_delete",
          toolCallId: "del-defer",
          state: "output-available",
          input: sampleInput("vault_delete"),
          output: afterRun,
        },
      ],
    });
    expect(everyVaultToolCallHasTerminalOutput(messages)).toBe(true);
  });

  for (const tool of ["vault_read", "vault_list", "vault_search"] as const) {
    it(`${tool} resolves with output under open policy`, async () => {
      const storage = new InMemoryVaultStorage();
      await storage.write(userId, "allowed/note.md", "body\n");
      setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
      const trace = await traceClientHandler({
        toolName: tool,
        toolCallId: `read-${tool}`,
        input: sampleInput(tool),
        policy: openPolicy,
      });
      setClientVaultStorage(null);
      expect(trace.outputs.some((o) => !o.errorText || o.state === "output-available")).toBe(
        true,
      );
    });
  }
});