import { describe, expect, test, beforeEach } from "bun:test";
import type { RevisionCapableVaultStorage, VaultStorage } from "@/types/vault";
import { isRevisionCapableStorage } from "./note-revision-engine";
import { parseFrontmatter, extractWikilinks } from "./markdown";
import { vaultSearch } from "./search";
import { buildVaultGraph } from "./graph";

export const VAULT_CONTRACT_USER = "contract-test-user";

const CONTRACT_USER = VAULT_CONTRACT_USER;

const SAMPLE_NOTE = `---
title: "TypeScript"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-02T00:00:00.000Z"
tags: [lang, typed]
type: concept
---

# TypeScript

A typed superset of JavaScript. See also [[javascript]].
`;

const LINKED_NOTE = `---
title: "JavaScript"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [lang]
type: concept
---

# JavaScript

Runtime language.
`;

async function moveNote(
  storage: VaultStorage,
  userId: string,
  fromPath: string,
  toPath: string,
): Promise<void> {
  const content = await storage.read(userId, fromPath);
  if (content === null) {
    throw new Error(`Cannot move missing note: ${fromPath}`);
  }
  await storage.write(userId, toPath, content);
  await storage.delete(userId, fromPath);
}

/**
 * Shared behavioural contract for every {@link VaultStorage} implementation.
 * Run against in-memory storage in CI; optionally against Postgres when DATABASE_URL is set.
 */
export function describeVaultStorageContract(
  implementationName: string,
  createStorage: () => VaultStorage,
  options?: { beforeEachSetup?: (storage: VaultStorage) => void | Promise<void> },
): void {
  describe(`${implementationName} VaultStorage contract`, () => {
    let storage: VaultStorage;

    beforeEach(async () => {
      storage = createStorage();
      await options?.beforeEachSetup?.(storage);
    });

    test("create, read, update, delete", async () => {
      await storage.write(CONTRACT_USER, "notes/hello.md", "# Hello");
      expect(await storage.read(CONTRACT_USER, "notes/hello.md")).toBe("# Hello");
      expect(await storage.exists(CONTRACT_USER, "notes/hello.md")).toBe(true);

      await storage.write(CONTRACT_USER, "notes/hello.md", "# Hello v2");
      expect(await storage.read(CONTRACT_USER, "notes/hello.md")).toBe("# Hello v2");

      await storage.delete(CONTRACT_USER, "notes/hello.md");
      expect(await storage.read(CONTRACT_USER, "notes/hello.md")).toBe(null);
      expect(await storage.exists(CONTRACT_USER, "notes/hello.md")).toBe(false);
    });

    test("list respects directory and recursion", async () => {
      await storage.write(CONTRACT_USER, "concepts/a.md", "a");
      await storage.write(CONTRACT_USER, "concepts/nested/b.md", "b");
      await storage.write(CONTRACT_USER, "other.md", "c");

      const shallow = await storage.list(CONTRACT_USER, "concepts", false);
      expect(shallow.sort()).toEqual(["concepts/a.md", "concepts/nested"]);

      const recursive = await storage.list(CONTRACT_USER, "concepts", true);
      expect(recursive.sort()).toEqual(["concepts/a.md", "concepts/nested/b.md"]);
    });

    test("move / rename preserves content", async () => {
      await storage.write(CONTRACT_USER, "draft.md", "draft content");
      if (isRevisionCapableStorage(storage)) {
        await storage.moveNote(CONTRACT_USER, "draft.md", "published/final.md");
      } else {
        await moveNote(storage, CONTRACT_USER, "draft.md", "published/final.md");
      }

      expect(await storage.read(CONTRACT_USER, "draft.md")).toBe(null);
      expect(await storage.read(CONTRACT_USER, "published/final.md")).toBe(
        "draft content",
      );
    });

    test("frontmatter and wikilinks round-trip", async () => {
      await storage.write(CONTRACT_USER, "concepts/typescript.md", SAMPLE_NOTE);
      await storage.write(CONTRACT_USER, "concepts/javascript.md", LINKED_NOTE);

      const raw = await storage.read(CONTRACT_USER, "concepts/typescript.md");
      expect(raw).not.toBeNull();
      const fm = parseFrontmatter(raw!);
      expect(fm?.title).toBe("TypeScript");
      expect(fm?.tags).toEqual(["lang", "typed"]);
      expect(fm?.type).toBe("concept");

      const links = extractWikilinks(raw!);
      expect(links).toContain("javascript");
    });

    test("search and graph integrate with storage", async () => {
      await storage.write(CONTRACT_USER, "concepts/typescript.md", SAMPLE_NOTE);
      await storage.write(CONTRACT_USER, "concepts/javascript.md", LINKED_NOTE);

      const results = await vaultSearch(
        CONTRACT_USER,
        "TypeScript typed",
        "fulltext",
        5,
        storage,
      );
      expect(results.some((r) => r.path === "concepts/typescript.md")).toBe(true);

      const graph = await buildVaultGraph(CONTRACT_USER, storage);
      expect(graph.nodes.length).toBe(2);

      let typescriptId = "concepts/typescript.md";
      let javascriptId = "concepts/javascript.md";
      if (isRevisionCapableStorage(storage)) {
        const tsHead = await storage.getNoteHead(CONTRACT_USER, "concepts/typescript.md");
        const jsHead = await storage.getNoteHead(CONTRACT_USER, "concepts/javascript.md");
        typescriptId = tsHead?.noteId ?? typescriptId;
        javascriptId = jsHead?.noteId ?? javascriptId;
      }

      expect(
        graph.edges.some(
          (e) => e.source === typescriptId && e.target === javascriptId,
        ),
      ).toBe(true);
    });

    test("isolates users", async () => {
      await storage.write("user-a", "shared.md", "a");
      await storage.write("user-b", "shared.md", "b");
      expect(await storage.read("user-a", "shared.md")).toBe("a");
      expect(await storage.read("user-b", "shared.md")).toBe("b");
    });
  });
}