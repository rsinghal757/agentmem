import { describe, expect, test } from "bun:test";
import { queryTermsFromSearchQuery, tokenizeForSearch } from "./tokenize";
import { searchIndexedVaultDocuments } from "./search-from-index";
import { hashVaultNoteContent } from "./content-hash";
import type { VaultSearchDocument } from "./types";

function searchDoc(partial: Omit<VaultSearchDocument, "contentHash" | "indexVersion">): VaultSearchDocument {
  const body = partial.body;
  return {
    ...partial,
    contentHash: hashVaultNoteContent(body),
    indexVersion: 1,
  };
}

describe("search tokenization", () => {
  test("preserves C++, C#, and single-letter R queries", () => {
    expect(tokenizeForSearch("C++")).toEqual(["c++"]);
    expect(tokenizeForSearch("C#")).toEqual(["c#"]);
    expect(tokenizeForSearch("R")).toEqual(["r"]);
    expect(queryTermsFromSearchQuery("C++")).toEqual(["c++"]);
    expect(queryTermsFromSearchQuery("C#")).toEqual(["c#"]);
    expect(queryTermsFromSearchQuery("R")).toEqual(["r"]);
  });

  test("indexed fulltext finds notes mentioning C++", () => {
    const docs: VaultSearchDocument[] = [
      searchDoc({
        userId: "u",
        path: "langs/cpp.md",
        title: "C++",
        tags: [],
        type: "reference",
        corpus: "notes about c++ templates",
        body: "notes about C++ templates",
        headings: [],
        wikilinks: [],
        updatedAt: 1000,
        wordCount: 4,
      }),
      searchDoc({
        userId: "u",
        path: "food.md",
        title: "Bread",
        tags: [],
        type: "reference",
        corpus: "banana bread",
        body: "banana bread",
        headings: [],
        wikilinks: [],
        updatedAt: 2000,
        wordCount: 2,
      }),
    ];

    const results = searchIndexedVaultDocuments(docs, "C++", {
      mode: "fulltext",
      limit: 5,
      embeddingsEnabled: false,
    });
    expect(results[0]?.path).toBe("langs/cpp.md");
  });

  test("indexed fulltext finds C# and R language notes", () => {
    const mk = (notePath: string, corpus: string): VaultSearchDocument =>
      searchDoc({
        userId: "u",
        path: notePath,
        title: null,
        tags: [],
        type: "reference",
        corpus,
        body: corpus,
        headings: [],
        wikilinks: [],
        updatedAt: 1,
        wordCount: 2,
      });

    const csharp = searchIndexedVaultDocuments([mk("csharp.md", "interop with c# dotnet")], "C#", {
      mode: "fulltext",
      limit: 5,
      embeddingsEnabled: false,
    });
    expect(csharp).toHaveLength(1);

    const rLang = searchIndexedVaultDocuments(
      [mk("r.md", "statistics in r language"), mk("other.md", "python only")],
      "R",
      { mode: "fulltext", limit: 5, embeddingsEnabled: false },
    );
    expect(rLang[0]?.path).toBe("r.md");
  });
});