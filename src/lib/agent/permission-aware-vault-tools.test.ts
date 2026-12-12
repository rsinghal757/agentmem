import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "./permission-aware-vault-tools";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "./permissions/defaults";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import {
  VAULT_TOOL_NAMES,
  type VaultToolName,
} from "@/lib/vault/vault-tool-names";

const userId = "scope-invariant-user";

const scopedPolicy: AgentPermissionPolicy = {
  readScope: { kind: "folders", folders: ["projects/public"] },
  allowCreate: true,
  allowUpdate: true,
  allowDelete: true,
  allowLink: true,
  requireApprovalForDelete: false,
  requireApprovalForWriteOnExisting: false,
  substantialNoteWordThreshold: 80,
  requireApprovalForLink: false,
  folderPermissions: [],
};

const disclosure = {
  ...DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  excludedPathPrefixes: ["projects/public/secret"],
};

function collectPathsFromToolOutput(
  toolName: VaultToolName,
  output: unknown,
): string[] {
  if (!output || typeof output !== "object") {
    return [];
  }
  const record = output as Record<string, unknown>;
  const paths: string[] = [];
  if (typeof record.path === "string") {
    paths.push(record.path);
  }
  if (typeof record.fromPath === "string") {
    paths.push(record.fromPath);
  }
  if (typeof record.toPath === "string") {
    paths.push(record.toPath);
  }
  if (Array.isArray(record.files)) {
    for (const file of record.files) {
      if (typeof file === "string") {
        paths.push(file);
      }
    }
  }
  if (Array.isArray(record.results)) {
    for (const result of record.results) {
      if (result && typeof result === "object" && typeof (result as { path?: string }).path === "string") {
        paths.push((result as { path: string }).path);
      }
    }
  }
  if (toolName === "vault_read" && record.found === false) {
    return [];
  }
  void toolName;
  return paths;
}

function isPathInScope(path: string): boolean {
  return path.startsWith("projects/public/") && !path.includes("secret");
}

describe("runVaultToolWithPermissions scoped outputs", () => {
  const storage = new InMemoryVaultStorage();

  it("shallow root listing keeps ancestor directory toward scoped folder", async () => {
    const listUser = `${userId}-shallow-root`;
    const shallowStorage = new InMemoryVaultStorage();
    await shallowStorage.write(listUser, "projects/public/note.md", "# n\n");
    await shallowStorage.write(listUser, "other/top.md", "# o\n");

    const output = await runVaultToolWithPermissions({
      toolName: "vault_list",
      userId: listUser,
      storage: shallowStorage,
      input: { directory: "", recursive: false },
      policy: scopedPolicy,
      disclosure,
    });

    const paths = collectPathsFromToolOutput("vault_list", output);
    expect(paths).toContain("projects");
    expect(paths).not.toContain("other");
  });

  it("filters recursive list under an ancestor directory", async () => {
    await storage.write(userId, "projects/public/ok.md", "# ok\n");
    await storage.write(userId, "projects/public/secret/hidden.md", "# hidden\n");
    await storage.write(userId, "projects/private/leak.md", "# leak\n");

    const output = await runVaultToolWithPermissions({
      toolName: "vault_list",
      userId,
      storage,
      input: { directory: "projects", recursive: true },
      policy: scopedPolicy,
      disclosure,
    });

    const paths = collectPathsFromToolOutput("vault_list", output);
    expect(paths.some((p) => p.includes("private"))).toBe(false);
    expect(paths.some((p) => p.includes("secret"))).toBe(false);
    expect(paths).toContain("projects/public/ok.md");
  });

  it("invariant: permission-gated tools emit only in-scope paths", async () => {
    await storage.write(userId, "projects/public/note.md", "# scoped note about alpha\n");
    await storage.write(userId, "projects/private/secret.md", "# private alpha\n");
    await storage.write(userId, "projects/public/secret/hidden.md", "# hidden\n");

    await expect(
      runVaultToolWithPermissions({
        toolName: "vault_read",
        userId,
        storage,
        input: { path: "projects/private/secret.md" },
        policy: scopedPolicy,
        disclosure,
      }),
    ).rejects.toBeInstanceOf(AgentPermissionDeniedError);

    const searchOut = await runVaultToolWithPermissions({
      toolName: "vault_search",
      userId,
      storage,
      input: { query: "alpha", mode: "fulltext", limit: 10 },
      policy: scopedPolicy,
      disclosure,
    });
    for (const path of collectPathsFromToolOutput("vault_search", searchOut)) {
      expect(isPathInScope(path)).toBe(true);
    }

    const listOut = await runVaultToolWithPermissions({
      toolName: "vault_list",
      userId,
      storage,
      input: { directory: "projects/public", recursive: true },
      policy: scopedPolicy,
      disclosure,
    });
    for (const path of collectPathsFromToolOutput("vault_list", listOut)) {
      expect(isPathInScope(path)).toBe(true);
    }
  });

  it("indexed semantic search omits out-of-scope paths before limiting", async () => {
    const searchUser = `${userId}-semantic-scope`;
    const storageWithIndex = new InMemoryVaultStorage();
  await storageWithIndex.write(
      searchUser,
      "projects/private/top-secret.md",
      "---\ntitle: retrievalkw classified dossier\n---\n# classified\nretrievalkw secret contents must not leak\n",
    );
    await storageWithIndex.write(
      searchUser,
      "projects/public/visible.md",
      "---\ntitle: retrievalkw public note\n---\n# public\nretrievalkw visible contents\n",
    );

    const output = (await runVaultToolWithPermissions({
      toolName: "vault_search",
      userId: searchUser,
      storage: storageWithIndex,
      input: { query: "retrievalkw", mode: "semantic", limit: 1 },
      policy: scopedPolicy,
      disclosure,
      embeddingsEnabled: true,
    })) as { results: { path: string; snippet?: string }[] };

    expect(output.results).toHaveLength(1);
    expect(output.results[0]?.path).toBe("projects/public/visible.md");
    const serialized = JSON.stringify(output.results);
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("must not leak");
  });

  it("search applies limit after scope and disclosure filtering", async () => {
    const searchUser = `${userId}-search-limit`;
    const outOfScope = Array.from({ length: 12 }, (_, index) => {
      return `projects/private/hit-${index}.md`;
    });
    for (const path of outOfScope) {
      await storage.write(searchUser, path, `# private hit ${path}\nalpha\n`);
    }
    await storage.write(
      searchUser,
      "projects/public/visible.md",
      "# visible\nalpha\n",
    );

    const output = await runVaultToolWithPermissions({
      toolName: "vault_search",
      userId: searchUser,
      storage,
      input: { query: "alpha", mode: "fulltext", limit: 1 },
      policy: scopedPolicy,
      disclosure,
    });
    const paths = collectPathsFromToolOutput("vault_search", output);
    expect(paths).toEqual(["projects/public/visible.md"]);
  });

  it("agent vault tool surface excludes PR 06 revision/move mutations (user API only)", () => {
    const revisionLikeNames = [
      "vault_restore_revision",
      "vault_list_revisions",
      "vault_move",
      "restoreRevision",
      "moveNote",
    ];
    for (const name of revisionLikeNames) {
      expect(VAULT_TOOL_NAMES.includes(name as VaultToolName)).toBe(false);
    }
    expect(VAULT_TOOL_NAMES).toEqual([
      "vault_read",
      "vault_write",
      "vault_search",
      "vault_list",
      "vault_link",
      "vault_delete",
    ]);
  });
});