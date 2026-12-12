import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { vaultSearch } from "@/lib/vault/search";
import { buildSearchDocument } from "@/lib/vault/retrieval/search-document";
import {
  buildVaultGraph,
  focusGraphNeighborhood,
  getBacklinks,
  getForwardLinks,
  listOrphanNotes,
} from "@/lib/vault/graph";
import { extractHeadings, extractMarkdownLinks } from "@/lib/vault/markdown";
import { VAULT_SEARCH_INDEX_VERSION } from "@/lib/vault/retrieval/search-index-version";

const USER = "offline-search-graph-user";

const ALPHA = `---
title: "Alpha Note"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [alpha-tag, shared]
type: concept
---

# Unique Heading Signal

Alpha body mentions widgets.
See also [[beta]] and [Gamma path](concepts/gamma.md).
`;

const BETA = `---
title: "Beta Note"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [shared]
type: concept
---

Beta connects back with [[alpha]].
`;

const GAMMA = `---
title: "Gamma Note"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [gamma-only]
type: reference
---

Gamma is an orphan until linked.
`;

const PATH_ONLY = `---
title: "Unrelated Title"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: []
type: concept
---

Body without the distinctive path token.
`;

describe("Wave 3 P2-2 offline full-text search", () => {
  let storage: InMemoryVaultStorage;
  let fetchCalls: number;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
    fetchCalls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("hosted network must not be used for offline search");
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("indexes path and headings for local full-text search", async () => {
    await storage.write(USER, "projects/widgets-roadmap.md", PATH_ONLY);
    await storage.getSearchIndex().markSearchIndexBackfillComplete(USER);

    const byPath = await vaultSearch(USER, "widgets-roadmap", "fulltext", 5, storage);
    expect(byPath.some((r) => r.path === "projects/widgets-roadmap.md")).toBe(true);

    await storage.write(USER, "concepts/alpha.md", ALPHA);
    const byHeading = await vaultSearch(USER, "Unique Heading Signal", "fulltext", 5, storage);
    expect(byHeading[0]?.path).toBe("concepts/alpha.md");
    expect(fetchCalls).toBe(0);
  });

  test("ranks path and heading matches ahead of body-only hits and returns snippets", async () => {
    await storage.write(
      USER,
      "notes/body-hit.md",
      `---
title: "Body Hit"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: []
type: concept
---

This note mentions roadmap only in the prose body.
`,
    );
    await storage.write(USER, "projects/roadmap.md", PATH_ONLY);
    await storage.write(
      USER,
      "notes/heading-hit.md",
      `---
title: "Heading Hit"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: []
type: concept
---

# roadmap

Other words.
`,
    );
    await storage.getSearchIndex().markSearchIndexBackfillComplete(USER);

    const results = await vaultSearch(USER, "roadmap", "fulltext", 5, storage);
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results[0]?.path).toBe("projects/roadmap.md");
    expect(results.some((r) => r.path === "notes/heading-hit.md")).toBe(true);
    expect(results[0]?.snippet?.toLowerCase().length).toBeGreaterThan(0);
    expect(fetchCalls).toBe(0);
  });

  test("incrementally updates the local index on create, edit, rename, and delete", async () => {
    await storage.write(USER, "draft.md", ALPHA);
    let results = await vaultSearch(USER, "widgets", "fulltext", 5, storage);
    expect(results).toHaveLength(1);

    await storage.write(
      USER,
      "draft.md",
      ALPHA.replace("widgets", "sprockets"),
    );
    results = await vaultSearch(USER, "widgets", "fulltext", 5, storage);
    expect(results).toHaveLength(0);
    results = await vaultSearch(USER, "sprockets", "fulltext", 5, storage);
    expect(results).toHaveLength(1);

    await storage.moveNote(USER, "draft.md", "archive/draft.md");
    results = await vaultSearch(USER, "sprockets", "fulltext", 5, storage);
    expect(results).toHaveLength(1);
    expect(results[0]?.path).toBe("archive/draft.md");

    await storage.delete(USER, "archive/draft.md");
    results = await vaultSearch(USER, "sprockets", "fulltext", 5, storage);
    expect(results).toHaveLength(0);
    expect(fetchCalls).toBe(0);
  });

  test("search documents include path and heading tokens in the corpus", () => {
    const doc = buildSearchDocument(USER, "folder/note-name.md", ALPHA);
    expect(doc).not.toBeNull();
    expect(doc!.corpus).toContain("folder/note-name.md");
    expect(doc!.corpus).toContain("unique heading signal");
    expect(doc!.headings).toContain("Unique Heading Signal");
    expect(VAULT_SEARCH_INDEX_VERSION).toBeGreaterThanOrEqual(2);
  });
});

describe("Wave 3 P2-2 offline graph extraction and navigation", () => {
  let storage: InMemoryVaultStorage;
  let fetchCalls: number;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
    fetchCalls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("hosted network must not be used for offline graph");
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("extracts markdown headings and relative markdown links from note bodies", () => {
    expect(extractHeadings(ALPHA)).toEqual(["Unique Heading Signal"]);
    expect(extractMarkdownLinks(ALPHA)).toEqual(["concepts/gamma.md"]);
  });

  test("builds a local graph with wikilinks, markdown links, tags, folders, and orphans", async () => {
    await storage.write(USER, "concepts/alpha.md", ALPHA);
    await storage.write(USER, "concepts/beta.md", BETA);
    await storage.write(USER, "concepts/gamma.md", GAMMA);

    const graph = await buildVaultGraph(USER, storage);
    expect(fetchCalls).toBe(0);
    expect(graph.nodes).toHaveLength(3);

    const alpha = graph.nodes.find((n) => n.path === "concepts/alpha.md");
    const beta = graph.nodes.find((n) => n.path === "concepts/beta.md");
    const gamma = graph.nodes.find((n) => n.path === "concepts/gamma.md");
    expect(alpha?.folder).toBe("concepts");
    expect(alpha?.tags).toContain("shared");
    expect(gamma?.tags).toContain("gamma-only");

    expect(
      graph.edges.some(
        (e) =>
          e.source === alpha!.id &&
          e.target === beta!.id &&
          (e.kind === "wikilink" || e.kind === undefined),
      ),
    ).toBe(true);
    expect(
      graph.edges.some(
        (e) => e.source === alpha!.id && e.target === gamma!.id && e.kind === "markdown",
      ),
    ).toBe(true);

    const orphans = listOrphanNotes(graph);
    expect(orphans.some((n) => n.path === "concepts/gamma.md")).toBe(false);
    expect(listOrphanNotes(graph).every((n) => n.backlinks === 0)).toBe(true);

    // Drop markdown edge target by rebuilding without gamma linked from alpha.
    await storage.write(
      USER,
      "concepts/alpha.md",
      ALPHA.replace("and [Gamma path](concepts/gamma.md).", ""),
    );
    const unlinked = await buildVaultGraph(USER, storage);
    const orphanPaths = listOrphanNotes(unlinked).map((n) => n.path);
    expect(orphanPaths).toContain("concepts/gamma.md");
  });

  test("focuses a note neighborhood and resolves backlinks/forward links offline", async () => {
    await storage.write(USER, "concepts/alpha.md", ALPHA);
    await storage.write(USER, "concepts/beta.md", BETA);
    await storage.write(USER, "concepts/gamma.md", GAMMA);

    const graph = await buildVaultGraph(USER, storage);
    const alpha = graph.nodes.find((n) => n.path === "concepts/alpha.md")!;
    const focused = focusGraphNeighborhood(graph, alpha.id, 1);
    expect(focused.nodes.map((n) => n.path).sort()).toEqual([
      "concepts/alpha.md",
      "concepts/beta.md",
      "concepts/gamma.md",
    ]);
    expect(focused.edges.length).toBeGreaterThan(0);

    const backlinks = await getBacklinks(USER, "concepts/beta.md", storage);
    expect(backlinks.some((b) => b.path === "concepts/alpha.md")).toBe(true);

    const forward = await getForwardLinks(USER, "concepts/alpha.md", storage);
    expect(forward.some((f) => f.path === "concepts/beta.md")).toBe(true);
    expect(forward.some((f) => f.path === "concepts/gamma.md")).toBe(true);
    expect(fetchCalls).toBe(0);
  });

  test("filters graph nodes by tag or folder without network access", async () => {
    await storage.write(USER, "concepts/alpha.md", ALPHA);
    await storage.write(USER, "concepts/beta.md", BETA);
    await storage.write(USER, "other/gamma.md", GAMMA.replace("concepts/gamma.md", "other/gamma.md"));

    const { filterVaultGraph } = await import("@/lib/vault/graph");
    const graph = await buildVaultGraph(USER, storage);
    const byTag = filterVaultGraph(graph, { tag: "shared" });
    expect(byTag.nodes.map((n) => n.path).sort()).toEqual([
      "concepts/alpha.md",
      "concepts/beta.md",
    ]);
    const byFolder = filterVaultGraph(graph, { folder: "concepts" });
    expect(byFolder.nodes.every((n) => n.path.startsWith("concepts/"))).toBe(true);
    expect(fetchCalls).toBe(0);
  });
});
