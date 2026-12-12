import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { runVaultToolWithPermissions } from "../permission-aware-vault-tools";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "./defaults";
import type { AgentReadScope } from "@/types/agent-permissions";
import {
  isPathWithinReadScope,
  listDirectoryWithinReadScope,
} from "./path-scope";

const folderScope: AgentReadScope = {
  kind: "folders",
  folders: ["projects/public"],
};

const directoryCases = [
  "",
  "/",
  ".",
  "projects/public",
  "projects/public/",
  "Projects/Public",
  "projects",
  "projects/publicity",
  "projects/public/sub",
  "../projects/public",
] as const;

describe("listDirectoryWithinReadScope matrix", () => {
  for (const directory of directoryCases) {
    it(`allows or denies list for ${JSON.stringify(directory)}`, () => {
      const allowed = listDirectoryWithinReadScope(directory, folderScope);
      if (directory === "" || directory === "/" || directory === ".") {
        expect(allowed).toBe(true);
        return;
      }
      if (
        directory === "projects" ||
        directory === "projects/public" ||
        directory === "projects/public/" ||
        directory === "projects/public/sub" ||
        // Canonicalization collapses leading `..` so this resolves to projects/public.
        directory === "../projects/public"
      ) {
        expect(allowed).toBe(true);
        return;
      }
      expect(allowed).toBe(false);
    });
  }
});

describe("isPathWithinReadScope sibling and traversal cases", () => {
  const cases: { path: string; allowed: boolean }[] = [
    { path: "projects/public/note.md", allowed: true },
    { path: "projects/publicity/note.md", allowed: false },
    { path: "../secret.md", allowed: false },
    { path: "projects/private/x.md", allowed: false },
  ];
  for (const { path, allowed } of cases) {
    it(`${path} -> ${allowed}`, () => {
      expect(isPathWithinReadScope(path, folderScope)).toBe(allowed);
    });
  }
});

describe("vault_list at vault root filters to permitted folders", () => {
  it("lists only scoped paths when directory is empty", async () => {
    const userId = "scope-list-user";
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "projects/public/a.md", "# a\n");
    await storage.write(userId, "projects/private/secret.md", "# s\n");
    await storage.write(userId, "other.md", "# o\n");

    const output = await runVaultToolWithPermissions({
      toolName: "vault_list",
      userId,
      storage,
      input: { directory: "", recursive: true },
      policy: {
        readScope: folderScope,
        allowCreate: true,
        allowUpdate: true,
        allowDelete: true,
        allowLink: true,
        requireApprovalForDelete: true,
        requireApprovalForWriteOnExisting: true,
        substantialNoteWordThreshold: 5,
        requireApprovalForLink: true,
        folderPermissions: [],
      },
      disclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
      approved: false,
    });

    const paths = (output as { files?: string[] }).files ?? [];
    for (const path of paths) {
      expect(isPathWithinReadScope(path, folderScope)).toBe(true);
    }
    expect(paths.some((path) => path.includes("projects/public"))).toBe(true);
    expect(paths.some((path) => path.includes("private"))).toBe(false);
    expect(paths).not.toContain("other.md");
  });
});