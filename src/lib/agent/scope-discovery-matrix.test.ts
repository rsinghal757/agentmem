import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "./permission-aware-vault-tools";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "./permissions/defaults";
import type { AgentPermissionPolicy, AgentReadScope } from "@/types/agent-permissions";
import {
  isListPathAllowedInAgentOutputs,
  isPathAllowedInAgentOutputs,
} from "./permissions/path-output-filter";
import { isPathWithinReadScope } from "./permissions/path-scope";

const userId = "discovery-matrix";

const disclosure = {
  ...DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  excludedPathPrefixes: ["projects/public/secret"],
};

function policyForScope(readScope: AgentReadScope): AgentPermissionPolicy {
  return {
    readScope,
    allowCreate: true,
    allowUpdate: true,
    allowDelete: true,
    allowLink: true,
    requireApprovalForDelete: false,
    requireApprovalForWriteOnExisting: false,
    substantialNoteWordThreshold: 5,
    requireApprovalForLink: false,
    folderPermissions: [],
  };
}

async function seedDiscoveryVault(storage: InMemoryVaultStorage): Promise<void> {
  await storage.write(userId, "projects/public/ok.md", "# ok\n");
  await storage.write(userId, "projects/public/deep/nested/target.md", "# deep\n");
  await storage.write(userId, "projects/public/secret/hidden.md", "# hidden\n");
  await storage.write(userId, "projects/private/leak.md", "# leak\n");
  await storage.write(userId, "projects/publicity/wrong.md", "# wrong\n");
  await storage.write(userId, "docs/internal/x.md", "# docs\n");
  await storage.write(userId, "other.md", "# other\n");
}

async function shallowListDirectory(
  storage: InMemoryVaultStorage,
  policy: AgentPermissionPolicy,
  directory: string,
): Promise<string[]> {
  const output = await runVaultToolWithPermissions({
    toolName: "vault_list",
    userId,
    storage,
    input: { directory, recursive: false },
    policy,
    disclosure,
  });
  return (output as { files?: string[] }).files ?? [];
}

type DiscoveryCase = {
  name: string;
  readScope: AgentReadScope;
  tool: "vault_list" | "vault_read" | "vault_search";
  input: unknown;
  expectAllowed: boolean;
  assertOutput?: (output: unknown) => void;
};

describe("scope discovery matrix", () => {
  const folderScope: AgentReadScope = {
    kind: "folders",
    folders: ["projects/public"],
  };
  const multiScope: AgentReadScope = {
    kind: "folders",
    folders: ["projects/public", "docs"],
  };

  const listCases: DiscoveryCase[] = [
    {
      name: "shallow root exposes ancestor projects only",
      readScope: folderScope,
      tool: "vault_list",
      input: { directory: "", recursive: false },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        expect(files).toContain("projects");
        expect(files).not.toContain("other");
        expect(files).not.toContain("projects/private");
        expect(files).not.toContain("projects/publicity");
        expect(files).not.toContain("docs");
      },
    },
    {
      name: "shallow projects shows only public child folder",
      readScope: folderScope,
      tool: "vault_list",
      input: { directory: "projects", recursive: false },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        expect(files).toContain("projects/public");
        expect(files).not.toContain("projects/private");
        expect(files).not.toContain("projects/publicity");
      },
    },
    {
      name: "recursive root omits out-of-scope notes",
      readScope: folderScope,
      tool: "vault_list",
      input: { directory: "", recursive: true },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        for (const path of files) {
          expect(
            isPathWithinReadScope(path, folderScope) ||
              isListPathAllowedInAgentOutputs(path, policyForScope(folderScope), disclosure),
          ).toBe(true);
        }
        expect(files.some((p) => p.includes("private"))).toBe(false);
        expect(files.some((p) => p.includes("secret"))).toBe(false);
        expect(files.some((p) => p.includes("publicity"))).toBe(false);
        expect(files).toContain("projects/public/ok.md");
      },
    },
    {
      name: "nested permitted directory listing",
      readScope: folderScope,
      tool: "vault_list",
      input: { directory: "projects/public", recursive: true },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        expect(files).toContain("projects/public/ok.md");
        expect(files).not.toContain("projects/public/secret/hidden.md");
      },
    },
    {
      name: "shallow projects/public keeps in-scope descendant directory",
      readScope: folderScope,
      tool: "vault_list",
      input: { directory: "projects/public", recursive: false },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        expect(files).toContain("projects/public/deep");
        expect(files).not.toContain("projects/public/secret");
      },
    },
    {
      name: "multi-folder shallow root ancestors",
      readScope: multiScope,
      tool: "vault_list",
      input: { directory: "", recursive: false },
      expectAllowed: true,
      assertOutput: (output) => {
        const files = (output as { files?: string[] }).files ?? [];
        expect(files).toContain("projects");
        expect(files).toContain("docs");
        expect(files).not.toContain("other");
      },
    },
  ];

  for (const testCase of listCases) {
    it(testCase.name, async () => {
      const storage = new InMemoryVaultStorage();
      await seedDiscoveryVault(storage);
      const policy = policyForScope(testCase.readScope);
      const output = await runVaultToolWithPermissions({
        toolName: testCase.tool,
        userId,
        storage,
        input: testCase.input,
        policy,
        disclosure,
      });
      testCase.assertOutput?.(output);
    });
  }

  it("read denies paths outside scope", async () => {
    const storage = new InMemoryVaultStorage();
    await seedDiscoveryVault(storage);
    const policy = policyForScope(folderScope);
    await expect(
      runVaultToolWithPermissions({
        toolName: "vault_read",
        userId,
        storage,
        input: { path: "projects/private/leak.md" },
        policy,
        disclosure,
      }),
    ).rejects.toBeInstanceOf(AgentPermissionDeniedError);
  });

  it("search discloses only in-scope non-excluded hits", async () => {
    const storage = new InMemoryVaultStorage();
    await seedDiscoveryVault(storage);
    const policy = policyForScope(folderScope);
    const output = await runVaultToolWithPermissions({
      toolName: "vault_search",
      userId,
      storage,
      input: { query: "ok", mode: "fulltext", limit: 20 },
      policy,
      disclosure,
    });
    const results =
      (output as { results?: { path: string }[] }).results?.map((r) => r.path) ??
      [];
    for (const path of results) {
      expect(isPathAllowedInAgentOutputs(path, policy, disclosure)).toBe(true);
    }
    expect(results.some((p) => p.includes("private"))).toBe(false);
    expect(results.some((p) => p.includes("secret"))).toBe(false);
  });

  it("list path filter unit: ancestor vs sibling-prefix", () => {
    const policy = policyForScope(folderScope);
    expect(isListPathAllowedInAgentOutputs("projects", policy, disclosure)).toBe(
      true,
    );
    expect(
      isListPathAllowedInAgentOutputs("projects/public", policy, disclosure),
    ).toBe(true);
    expect(
      isListPathAllowedInAgentOutputs("projects/public/deep", policy, disclosure),
    ).toBe(true);
    expect(
      isListPathAllowedInAgentOutputs("projects/publicity", policy, disclosure),
    ).toBe(false);
    expect(
      isListPathAllowedInAgentOutputs("projects/private", policy, disclosure),
    ).toBe(false);
  });

  it("repeated shallow listings reach every permitted note without leaking scope", async () => {
    const storage = new InMemoryVaultStorage();
    await seedDiscoveryVault(storage);
    const policy = policyForScope(folderScope);
    const targetNote = "projects/public/deep/nested/target.md";

    const queue = [""];
    const visited = new Set<string>();
    const seenPaths = new Set<string>();

    while (queue.length > 0) {
      const directory = queue.shift()!;
      if (visited.has(directory)) {
        continue;
      }
      visited.add(directory);
      const entries = await shallowListDirectory(storage, policy, directory);
      for (const entry of entries) {
        seenPaths.add(entry);
        expect(
          isListPathAllowedInAgentOutputs(entry, policy, disclosure),
        ).toBe(true);
        if (!entry.endsWith(".md") && !visited.has(entry)) {
          queue.push(entry);
        }
      }
    }

    expect(seenPaths.has(targetNote)).toBe(true);
    expect([...seenPaths].some((p) => p.includes("private"))).toBe(false);
    expect([...seenPaths].some((p) => p.includes("publicity"))).toBe(false);
    expect([...seenPaths].some((p) => p.includes("secret"))).toBe(false);
    expect([...seenPaths].some((p) => p.includes("other"))).toBe(false);
  });
});