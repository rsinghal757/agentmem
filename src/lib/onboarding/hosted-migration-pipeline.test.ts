import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import type { VaultStorage } from "@/types/vault";
import { importHostedVaultIntoLocal } from "@/lib/vault/client/import-from-hosted";
import type { VaultMarkdownSource } from "@/lib/vault/client/vault-markdown-source";
import {
  formatMigrationSummary,
  previewHostedVaultMigration,
} from "./migration-preview";

const USER = "pipeline-user";

async function createTrackingHostedStorage(
  seed: Array<{ path: string; content: string }>,
): Promise<{ source: VaultMarkdownSource; storage: VaultStorage; writes: string[] }> {
  const storage = new InMemoryVaultStorage();
  const writes: string[] = [];
  const proxy = new Proxy(storage, {
    get(target, prop, receiver) {
      if (prop === "write" || prop === "delete" || prop === "rename" || prop === "move") {
        return async (...args: unknown[]) => {
          writes.push(String(prop));
          return Reflect.apply(
            Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown,
            target,
            args,
          );
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  for (const file of seed) {
    await proxy.write(USER, file.path, file.content);
  }
  writes.length = 0;

  const source: VaultMarkdownSource = {
    listMarkdownPaths: async () => {
      const files = await proxy.list(USER, "", true);
      return files.filter((path) => path.endsWith(".md"));
    },
    readContent: async (path) => proxy.read(USER, path),
  };

  return { source, storage: proxy, writes };
}

describe("hosted → local migration pipeline", () => {
  test("preview counts hosted markdown without mutating hosted storage", async () => {
    const { source, storage, writes } = await createTrackingHostedStorage([
      { path: "a.md", content: "alpha" },
      { path: "notes/b.md", content: "beta" },
    ]);

    const preview = await previewHostedVaultMigration(source);
    expect(preview.markdownFileCount).toBe(2);
    expect(preview.samplePaths).toEqual(["a.md", "notes/b.md"]);
    expect(writes).toHaveLength(0);
  });

  test("import copies content and preserves hosted rows", async () => {
    const hostedSeed = [
      { path: "ideas/one.md", content: "# One\n\nwikilink [[two]]" },
      { path: "ideas/two.md", content: "two" },
    ];
    const { source: hosted, storage: hostedStorage, writes } =
      await createTrackingHostedStorage(hostedSeed);
    const local = new InMemoryVaultStorage();
    const importResult = await importHostedVaultIntoLocal(USER, local, hosted);

    expect(importResult).toEqual({
      imported: 2,
      skipped: 0,
      conflicted: 0,
      unresolved: 0,
    });
    expect(await local.read(USER, "ideas/one.md")).toContain("wikilink");
    expect(await hostedStorage.read(USER, "ideas/one.md")).toBe(hostedSeed[0]!.content);
    expect(writes).toHaveLength(0);

    const summary = {
      ...importResult,
      markdownFileCount: hostedSeed.length,
    };
    expect(formatMigrationSummary(summary)).toContain("2 imported");
  });

  test("conflicts never delete hosted notes", async () => {
    const { source: hosted, storage: hostedStorage } = await createTrackingHostedStorage([
      { path: "x.md", content: "server body" },
    ]);
    const local = new InMemoryVaultStorage();
    await local.write(USER, "x.md", "local body");

    const result = await importHostedVaultIntoLocal(USER, local, hosted);
    expect(result.conflicted).toBe(1);
    expect(await hostedStorage.read(USER, "x.md")).toBe("server body");
    expect(await local.read(USER, "x (hosted copy).md")).toBe("server body");
  });
});