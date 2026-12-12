import { describe, expect, test } from "bun:test";
import { queryTermsFromQuery, scoreSearchDocument } from "./scoring";
import { searchIndexedVaultDocuments } from "./search-from-index";
import type { VaultSearchDocument } from "./types";

describe("search scoring", () => {
  test("queryTermsFromQuery strips stop words", () => {
    expect(queryTermsFromQuery("the graph and nodes")).toEqual(["graph", "nodes"]);
  });

  test("hybrid mode combines lexical and semantic signals", () => {
    const doc: VaultSearchDocument = {
      userId: "u",
      path: "a.md",
      title: "Graph",
      tags: ["math"],
      type: "concept",
      corpus: "graph nodes edges",
      body: "graph nodes edges",
      headings: [],
      wikilinks: [],
      updatedAt: 1000,
      wordCount: 3,
      contentHash: "a",
      indexVersion: 1,
      embedding: [1, 0, 0],
    };

    const scored = scoreSearchDocument({
      doc,
      query: "graph",
      queryTerms: ["graph"],
      queryLower: "graph",
      mode: "hybrid",
      embeddingsAvailable: true,
      now: 2000,
      maxUpdatedAt: 2000,
      minUpdatedAt: 0,
      backlinkCounts: new Map(),
    });

    expect(scored.fulltextScore).toBeGreaterThan(0);
    expect(scored.score).toBeGreaterThan(0);
  });

  test("semantic mode falls back to fulltext when embeddings are unavailable", () => {
    const graph: VaultSearchDocument = {
      userId: "u",
      path: "graph.md",
      title: "Graph",
      tags: ["math"],
      type: "concept",
      corpus: "graph nodes edges",
      body: "graph nodes edges",
      headings: [],
      wikilinks: [],
      updatedAt: 1000,
      wordCount: 3,
      contentHash: "b",
      indexVersion: 1,
    };
    const bread: VaultSearchDocument = {
      userId: "u",
      path: "bread.md",
      title: "Bread",
      tags: ["food"],
      type: "reference",
      corpus: "banana bread recipe",
      body: "banana bread recipe",
      headings: [],
      wikilinks: [],
      updatedAt: 2000,
      wordCount: 3,
      contentHash: "c",
      indexVersion: 1,
    };

    const results = searchIndexedVaultDocuments([graph, bread], "graph", {
      mode: "semantic",
      limit: 5,
      embeddingsEnabled: false,
    });

    expect(results[0]?.path).toBe("graph.md");
  });
});