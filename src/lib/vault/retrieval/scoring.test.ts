import { describe, expect, test } from "bun:test";
import { queryTermsFromQuery, scoreSearchDocument } from "./scoring";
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
      wikilinks: [],
      updatedAt: 1000,
      wordCount: 3,
      embedding: [1, 0, 0],
    };

    const scored = scoreSearchDocument({
      doc,
      query: "graph",
      queryTerms: ["graph"],
      queryLower: "graph",
      mode: "hybrid",
      now: 2000,
      maxUpdatedAt: 2000,
      minUpdatedAt: 0,
      backlinkCounts: new Map(),
    });

    expect(scored.fulltextScore).toBeGreaterThan(0);
    expect(scored.score).toBeGreaterThan(0);
  });
});