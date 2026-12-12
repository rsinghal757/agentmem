import { describe, expect, it, spyOn } from "bun:test";
import { InMemoryVaultStorage } from "./memory-storage";
import * as vaultSearchModule from "./search";
import {
  executeVaultDelete,
  executeVaultLink,
  executeVaultRead,
  executeVaultSearch,
  executeVaultTool,
  executeVaultWrite,
  parseVaultToolInvocation,
} from "./vault-tool-executors";
import { VAULT_TOOL_NAMES } from "./vault-tool-names";

const USER = "user-vault-tools";

describe("vault tool executors", () => {
  it("exposes the six canonical vault tool names", () => {
    expect(VAULT_TOOL_NAMES).toEqual([
      "vault_read",
      "vault_write",
      "vault_search",
      "vault_list",
      "vault_link",
      "vault_delete",
    ]);
  });

  it("rejects unknown tool names", () => {
    expect(() => parseVaultToolInvocation("vault_copy", {})).toThrow(
      /Unsupported tool/,
    );
  });

  it("read/write/search/list/link/delete against in-memory storage", async () => {
    const storage = new InMemoryVaultStorage();
    storage.clear();
    const context = { knownRevisions: new Map<string, string | null>() };

    const writeResult = await executeVaultWrite(
      USER,
      storage,
      {
        path: "concepts/alpha.md",
        content: `---
title: Alpha
type: concept
---

# Alpha
`,
        reason: "test",
      },
      context,
    );
    expect(writeResult.success).toBe(true);

    const readResult = await executeVaultRead(
      USER,
      storage,
      "concepts/alpha.md",
      context,
    );
    expect(readResult.found).toBe(true);
    if (readResult.found) {
      expect(readResult.content).toContain("# Alpha");
    }

    const listResult = await executeVaultTool("vault_list", USER, storage, {
      directory: "concepts",
      recursive: false,
    });
    expect(listResult).toEqual(
      expect.objectContaining({
        count: 1,
        files: expect.arrayContaining(["concepts/alpha.md"]),
      }),
    );

    const searchResult = await executeVaultTool("vault_search", USER, storage, {
      query: "Alpha",
      mode: "fulltext",
      limit: 5,
    });
    expect(searchResult).toEqual(
      expect.objectContaining({
        count: expect.any(Number),
      }),
    );

    await executeVaultWrite(
      USER,
      storage,
      {
        path: "concepts/beta.md",
        content: "# Beta\n",
        reason: "target",
      },
      context,
    );

    const linkResult = await executeVaultLink(
      USER,
      storage,
      {
        fromPath: "concepts/alpha.md",
        toPath: "concepts/beta.md",
        context: "relates to beta",
      },
      context,
    );
    expect(linkResult.success).toBe(true);

    const linked = await executeVaultRead(
      USER,
      storage,
      "concepts/alpha.md",
      context,
    );
    expect(linked.found).toBe(true);
    if (linked.found) {
      expect(linked.content).toContain("[[beta]]");
    }

    const betaHead = await storage.getNoteHead(USER, "concepts/beta.md");
    const deleteResult = await executeVaultDelete(
      USER,
      storage,
      {
        path: "concepts/beta.md",
        reason: "cleanup",
        expectedRevisionId: betaHead?.currentRevisionId ?? null,
      },
      context,
    );
    expect(deleteResult.success).toBe(true);

    const missing = await executeVaultDelete(USER, storage, {
      path: "concepts/beta.md",
      reason: "again",
    });
    expect(missing.success).toBe(false);
  });

  it("validates vault_write input shape", async () => {
    const storage = new InMemoryVaultStorage();
    await expect(
      executeVaultTool("vault_write", USER, storage, {
        path: "x.md",
        content: "hi",
      }),
    ).rejects.toThrow();
  });

  it("threads embeddingsEnabled into vaultSearch for semantic agent search", async () => {
    const storage = new InMemoryVaultStorage();
    const spy = spyOn(vaultSearchModule, "vaultSearch").mockResolvedValue([]);

  try {
      await executeVaultSearch(
        USER,
        storage,
        { query: "graph", mode: "semantic", limit: 3 },
        { embeddingsEnabled: true },
      );

      expect(spy).toHaveBeenCalledWith(
        USER,
        "graph",
        "semantic",
        3,
        storage,
        { embeddingsEnabled: true },
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("requires a non-empty user id", async () => {
    const storage = new InMemoryVaultStorage();
    await expect(
      executeVaultTool("vault_read", "  ", storage, { path: "a.md" }),
    ).rejects.toThrow(/authenticated user id/);
  });
});