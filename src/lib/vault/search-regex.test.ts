import { describe, expect, test } from "bun:test";
import { countTermOccurrences } from "./search";
import { vaultSearch } from "./search";
import { InMemoryVaultStorage } from "./memory-storage";

describe("vault search regex safety", () => {
  test("countTermOccurrences handles regex metacharacters", () => {
    const text = "cost is (high) for RE.* test";
    expect(countTermOccurrences(text, "(high)")).toBe(1);
    expect(countTermOccurrences(text, "RE.*")).toBe(1);
  });

  test("vaultSearch does not throw on special-character queries", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "search-regex-user";
    await storage.write(
      userId,
      "note.md",
      `---
title: "Test"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: []
type: reference
---

Body with (parens) and stars ** and brackets [].
`,
    );

    await expect(
      vaultSearch(userId, "(parens) RE.* [brackets]", "fulltext", 5, storage),
    ).resolves.toBeDefined();
  });
});