import { describe, expect, test, beforeEach } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { vaultSearch } from "@/lib/vault/search";
import { rebuildVaultSearchIndex } from "./rebuild";

const USER = "retrieval-test-user";

const NOTE_A = `---
title: "Graph Theory"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [math, graph]
type: concept
---

Vertices and edges form a **graph** structure.
`;

const NOTE_B = `---
title: "Bread Recipe"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [food]
type: reference
---

Bake banana bread at 350F.
`;

describe("incremental vault search index", () => {
  describe("InMemoryVaultStorage", () => {
    let storage: InMemoryVaultStorage;

    beforeEach(() => {
      storage = new InMemoryVaultStorage();
    });

    test("vaultSearch ranks matching notes via index without extra reads", async () => {
      await storage.write(USER, "math/graph.md", NOTE_A);
      await storage.write(USER, "food/bread.md", NOTE_B);
      await storage.getSearchIndex().markSearchIndexBackfillComplete(USER);

      let readCount = 0;
      const tracking = new Proxy(storage, {
        get(target, prop, receiver) {
          if (prop === "read") {
            return async (...args: Parameters<typeof target.read>) => {
              readCount += 1;
              return target.read(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const results = await vaultSearch(USER, "graph vertices", "fulltext", 5, tracking);
      expect(results[0]?.path).toBe("math/graph.md");
      expect(readCount).toBe(0);
    });

    test("index updates on write and delete", async () => {
      await storage.write(USER, "draft.md", NOTE_A);
      let results = await vaultSearch(USER, "graph", "fulltext", 5, storage);
      expect(results).toHaveLength(1);

      await storage.delete(USER, "draft.md");
      results = await vaultSearch(USER, "graph", "fulltext", 5, storage);
      expect(results).toHaveLength(0);
    });

    test("semantic mode uses local embeddings when enabled", async () => {
      await storage.write(USER, "math/graph.md", NOTE_A);
      await storage.write(USER, "food/bread.md", NOTE_B);
      const index = storage.getSearchIndex();
      await rebuildVaultSearchIndex(USER, storage, index, { embeddingsEnabled: true });

      const results = await vaultSearch(USER, "graph traversal edges", "semantic", 5, storage, {
        embeddingsEnabled: true,
      });
      expect(results[0]?.path).toBe("math/graph.md");
    });
  });

  describe("IndexedDbVaultStorage", () => {
    let storage: IndexedDbVaultStorage;
    const idbName = `agentmem-vault-search-test-${crypto.randomUUID()}`;

    beforeEach(async () => {
      storage = new IndexedDbVaultStorage(indexedDB, idbName);
      await storage.clear();
    });

    test("persists search index across instances", async () => {
      await storage.write(USER, "math/graph.md", NOTE_A);
      const index = storage.getSearchIndex();
      const docs = await index.listForUser(USER);
      expect(docs).toHaveLength(1);
      expect(docs[0]?.title).toBe("Graph Theory");

      const second = new IndexedDbVaultStorage(indexedDB, idbName);
      const results = await vaultSearch(USER, "vertices", "fulltext", 5, second);
      expect(results[0]?.path).toBe("math/graph.md");
    });
  });
});