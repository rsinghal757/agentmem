import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { evaluateVaultToolPermission } from "./permissions/check";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "./permission-aware-vault-tools";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "./permissions/defaults";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import {
  capturePostMutationContent,
  capturePreMutationContent,
} from "./client-vault-tool-handler";
import { collectNotePathsUsedSinceLastUserMessage } from "./collect-notes-used-from-messages";
import type { UIMessage } from "ai";

const userId = "matrix-user";
const disclosure = DEFAULT_AGENT_CONTEXT_DISCLOSURE;

const openPolicy: AgentPermissionPolicy = {
  readScope: { kind: "vault" },
  allowCreate: true,
  allowUpdate: true,
  allowDelete: true,
  allowLink: true,
  requireApprovalForDelete: true,
  requireApprovalForWriteOnExisting: true,
  substantialNoteWordThreshold: 5,
  requireApprovalForLink: true,
  folderPermissions: [],
};

const scopedPolicy: AgentPermissionPolicy = {
  ...openPolicy,
  readScope: { kind: "folders", folders: ["allowed"] },
};

type MatrixCase = {
  name: string;
  tool: VaultToolName;
  input: unknown;
  policy: AgentPermissionPolicy;
  approved?: boolean;
  setup?: (storage: InMemoryVaultStorage) => Promise<void>;
  expectDecision: "allow" | "deny" | "require_approval";
  expectRun?: boolean;
};

const mutationTools: VaultToolName[] = ["vault_write", "vault_link", "vault_delete"];

describe("vault mutation permission matrix", () => {
  const cases: MatrixCase[] = [
    {
      name: "local write allowed in scope",
      tool: "vault_write",
      input: { path: "allowed/new.md", content: "# n\n", reason: "r" },
      policy: scopedPolicy,
      expectDecision: "allow",
      expectRun: true,
    },
    {
      name: "local write denied out of scope",
      tool: "vault_write",
      input: { path: "secret/out.md", content: "# n\n", reason: "r" },
      policy: scopedPolicy,
      expectDecision: "deny",
      expectRun: false,
    },
    {
      name: "delete needs approval until approved",
      tool: "vault_delete",
      input: { path: "allowed/x.md", reason: "cleanup" },
      policy: openPolicy,
      setup: async (storage) => {
        await storage.write(userId, "allowed/x.md", "# x\n");
      },
      expectDecision: "require_approval",
      expectRun: false,
    },
    {
      name: "delete runs after approval with snapshots",
      tool: "vault_delete",
      input: { path: "allowed/x.md", reason: "cleanup" },
      policy: openPolicy,
      approved: true,
      setup: async (storage) => {
        await storage.write(userId, "allowed/x.md", "body line\n");
      },
      expectDecision: "allow",
      expectRun: true,
    },
    {
      name: "link needs approval until approved",
      tool: "vault_link",
      input: {
        fromPath: "allowed/a.md",
        toPath: "allowed/b.md",
        context: "related",
      },
      policy: openPolicy,
      setup: async (storage) => {
        await storage.write(userId, "allowed/a.md", "# a\n");
        await storage.write(userId, "allowed/b.md", "# b\n");
      },
      expectDecision: "require_approval",
      expectRun: false,
    },
    {
      name: "link runs after approval with snapshots",
      tool: "vault_link",
      input: {
        fromPath: "allowed/a.md",
        toPath: "allowed/b.md",
        context: "related",
      },
      policy: openPolicy,
      approved: true,
      setup: async (storage) => {
        await storage.write(userId, "allowed/a.md", "# a\n");
        await storage.write(userId, "allowed/b.md", "# b\n");
      },
      expectDecision: "allow",
      expectRun: true,
    },
  ];

  for (const scenario of cases) {
    it(scenario.name, async () => {
      const storage = new InMemoryVaultStorage();
      if (scenario.setup) {
        await scenario.setup(storage);
      }

      let input = scenario.input as Record<string, unknown>;
      if (scenario.tool === "vault_write" || scenario.tool === "vault_delete") {
        const pathName = String(input.path ?? "");
        const head = await storage.getNoteHead(userId, pathName);
        input = {
          ...input,
          expectedRevisionId: head?.currentRevisionId ?? null,
        };
      } else if (scenario.tool === "vault_link") {
        const fromPath = String(input.fromPath ?? "");
        const head = await storage.getNoteHead(userId, fromPath);
        input = {
          ...input,
          expectedRevisionId: head?.currentRevisionId ?? null,
        };
      }

      let existing: string | null = null;
      if (scenario.tool === "vault_write") {
        const path = String(input.path ?? "");
        existing = await storage.read(userId, path);
      }

      const decision = evaluateVaultToolPermission(
        scenario.tool,
        input,
        scenario.policy,
        { approved: scenario.approved, existingContent: existing },
      );
      expect(decision.action).toBe(scenario.expectDecision);

      if (!scenario.expectRun) {
        await expect(
          runVaultToolWithPermissions({
            toolName: scenario.tool,
            userId,
            storage,
            input,
            policy: scenario.policy,
            disclosure,
            approved: scenario.approved,
          }),
        ).rejects.toBeInstanceOf(AgentPermissionDeniedError);
        return;
      }

      const pre = await capturePreMutationContent(
        userId,
        scenario.tool,
        input,
        storage,
      );
      const output = await runVaultToolWithPermissions({
        toolName: scenario.tool,
        userId,
        storage,
        input,
        policy: scenario.policy,
        disclosure,
        approved: scenario.approved,
      });
      const post = await capturePostMutationContent(
        userId,
        scenario.tool,
        input,
        output,
        storage,
      );
      if (scenario.tool === "vault_delete") {
        expect(pre).not.toBeNull();
        expect(post).toBeNull();
      } else if (scenario.tool === "vault_write") {
        expect(post).not.toBeNull();
      } else {
        expect(pre).not.toBeNull();
        expect(post).not.toBeNull();
      }

      const messages: UIMessage[] = [
        { id: "u", role: "user", parts: [{ type: "text", text: "go" }] },
        {
          id: "a",
          role: "assistant",
          parts: [
            {
              type: `tool-${scenario.tool}`,
              toolCallId: "tc-1",
              state: "output-available",
              input: scenario.input,
              output,
            },
          ],
        },
      ];
      const notesUsed = collectNotePathsUsedSinceLastUserMessage(messages);
      expect(notesUsed.length).toBeGreaterThan(0);
    });
  }

  it("covers all mutating vault tools in the matrix", () => {
    expect(mutationTools.every((tool) => cases.some((c) => c.tool === tool))).toBe(
      true,
    );
  });
});