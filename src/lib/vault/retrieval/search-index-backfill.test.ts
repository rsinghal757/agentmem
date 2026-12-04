import { describe, expect, test, beforeEach } from "bun:test";
import type { VaultStorage } from "@/types/vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { vaultSearch } from "@/lib/vault/search";
import { buildSearchDocument } from "./search-document";
import { ensureVaultSearchIndexReady } from "./search-index-backfill";
import type { VaultSearchDocument, VaultSearchIndex } from "./types";

const USER = "backfill-regression-user";

const OLD_NOTE = `---
title: "Graph"
tags: [math]
type: concept
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
---

UniqueOldTerm appears in graph nodes and edges.
`;

const NEW_NOTE = `---
title: "Bread"
tags: [food]
type: reference
created: "2026-01-02T00:00:00.000Z"
updated: "2026-01-02T00:00:00.000Z"
---

Freshly edited banana bread recipe.
`;

describe("search index backfill completion marker", () => {
  let storage: InMemoryVaultStorage;

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
  });

  test("does not treat a single incremental index entry as a completed backfill", async () => {
    await storage.write(USER, "math/graph.md", OLD_NOTE);
    await storage.write(USER, "food/bread.md", NEW_NOTE);

    const index = storage.getSearchIndex();
    await index.removeAllForUser(USER);
    const editedOnly = buildSearchDocument(USER, "food/bread.md", NEW_NOTE, {
      updatedAt: Date.now(),
    });
    expect(editedOnly).not.toBeNull();
    await index.upsert(editedOnly!);
    expect(await index.isSearchIndexBackfillComplete(USER)).toBe(false);

    const results = await vaultSearch(USER, "UniqueOldTerm", "fulltext", 5, storage);
    expect(results.some((result) => result.path === "math/graph.md")).toBe(true);
    expect(await index.isSearchIndexBackfillComplete(USER)).toBe(true);
  });
});

describe("hosted search index backfill", () => {
  test("completes once when hosted refresh indexes empty notes", async () => {
    let refreshCalls = 0;
    let backfillComplete = false;

    const index: VaultSearchIndex = {
      upsert: async () => {},
      compareAndSetIncremental: async () => "written",
      compareAndSetFromRebuild: async () => "written",
      getDocument: async () => null,
      remove: async () => {},
      removeAllForUser: async () => {},
      listForUser: async () => [],
      isSearchIndexBackfillComplete: async () => backfillComplete,
      markSearchIndexBackfillComplete: async () => {},
      clearSearchIndexBackfillComplete: async () => {
        backfillComplete = false;
      },
    };

    const storage = {
      read: async () => "",
      write: async () => {},
      delete: async () => {},
      list: async () => ["empty.md"],
      exists: async () => true,
      refreshSearchDerivedFields: async () => {
        refreshCalls += 1;
        backfillComplete = true;
        return 1;
      },
    } as VaultStorage & {
      refreshSearchDerivedFields: () => Promise<number>;
    };

    await ensureVaultSearchIndexReady(USER, storage, index, { wantsEmbeddings: false });
    await ensureVaultSearchIndexReady(USER, storage, index, { wantsEmbeddings: false });

    expect(refreshCalls).toBe(1);
    expect(backfillComplete).toBe(true);
  });

  test("uses refreshSearchDerivedFields without per-note rebuild/listForUser churn", async () => {
    let listForUserCalls = 0;
    let refreshCalls = 0;

    const index: VaultSearchIndex = {
      upsert: async () => {},
      compareAndSetIncremental: async () => "written",
      compareAndSetFromRebuild: async () => "written",
      getDocument: async () => null,
      remove: async () => {},
      removeAllForUser: async () => {},
      listForUser: async () => {
        listForUserCalls += 1;
        return [] as VaultSearchDocument[];
      },
      isSearchIndexBackfillComplete: async () => false,
      markSearchIndexBackfillComplete: async () => {},
      clearSearchIndexBackfillComplete: async () => {},
    };

    const storage = {
      read: async () => null,
      write: async () => {},
      delete: async () => {},
      list: async () => [],
      exists: async () => false,
      refreshSearchDerivedFields: async () => {
        refreshCalls += 1;
        return 2;
      },
    } as VaultStorage & {
      refreshSearchDerivedFields: () => Promise<number>;
    };

    await ensureVaultSearchIndexReady(USER, storage, index, {
      wantsEmbeddings: false,
    });

    expect(refreshCalls).toBe(1);
    expect(listForUserCalls).toBe(0);
  });
});