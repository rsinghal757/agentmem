/**
 * Wave 3 / P2-5: Meaningful semantic retrieval beyond token hashing.
 *
 * REPRO: feature-hash ("hash-vector") bag-of-words embeddings cannot retrieve
 * conceptually related notes when the query and note share zero exact tokens,
 * and can falsely conflate unrelated tokens via hash collisions.
 *
 * Permanent regressions assert the upgraded local-dense / hybrid RRF path
 * recovers synonym/paraphrase matches offline without network calls.
 */
import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { vaultSearch } from "@/lib/vault/search";
import {
  cosineSimilarity,
  hashVectorEmbedding,
  localDenseEmbedding,
  resolveEmbeddingBackend,
} from "./embeddings";
import { buildSearchDocument } from "./search-document";
import { searchIndexedVaultDocuments } from "./search-from-index";
import { expandQueryTerms } from "./query-expansion";
import { reciprocalRankFusion } from "./rrf";
import type { VaultSearchDocument } from "./types";

const USER = "semantic-retrieval-user";

const RELATED_NOTE = `---
title: "Vehicle Shopping Notes"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-01T00:00:00.000Z"
tags: [transport]
type: concept
---

# Buying a used car

Tips for purchasing a reliable vehicle without overpaying.
`;

const UNRELATED_NOTE = `---
title: "Sourdough Starter"
created: "2026-01-01T00:00:00.000Z"
updated: "2026-01-02T00:00:00.000Z"
tags: [food]
type: reference
---

# Baking bread

Flour, water, and patience make a great loaf.
`;

/** Query tokens share zero exact overlap with the related note's body/title tokens. */
const ZERO_OVERLAP_QUERY = "automobile acquisition";

function docFromMarkdown(
  path: string,
  content: string,
  embeddingsEnabled: boolean,
): VaultSearchDocument {
  const doc = buildSearchDocument(USER, path, content, {
    embeddingsEnabled,
    updatedAt: path.includes("vehicle") ? 1_000 : 2_000,
  });
  if (!doc) throw new Error(`failed to build doc for ${path}`);
  return doc;
}

describe("Wave 3 P2-5 hash-vector limitations (REPRO)", () => {
  test("REPRO: hash-vector fails synonym retrieval with zero exact token overlap", () => {
    const query = hashVectorEmbedding(ZERO_OVERLAP_QUERY);
    const related = hashVectorEmbedding(
      "buying a used car tips for purchasing a reliable vehicle without overpaying",
    );
    const unrelated = hashVectorEmbedding(
      "flour water and patience make a great loaf baking bread",
    );

    const relatedSim = cosineSimilarity(query, related);
    const unrelatedSim = cosineSimilarity(query, unrelated);

    // Document the limitation: naive token hashing cannot prefer the synonym note.
    expect(relatedSim).toBeLessThanOrEqual(unrelatedSim + 1e-9);
  });

  test("REPRO: hash-vector can falsely conflate unrelated tokens via collisions", () => {
    // Force a collision by searching a small hash space for distinct tokens
    // that land in the same bucket with the same sign.
    const dimensions = 8;
    let collided = false;
    const tokens = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo",
      "foxtrot",
      "golf",
      "hotel",
      "india",
      "juliet",
      "kilo",
      "lima",
      "mike",
      "november",
      "oscar",
      "papa",
    ];
    for (let i = 0; i < tokens.length; i += 1) {
      for (let j = i + 1; j < tokens.length; j += 1) {
        const a = hashVectorEmbedding(tokens[i]!, dimensions);
        const b = hashVectorEmbedding(tokens[j]!, dimensions);
        if (cosineSimilarity(a, b) > 0.99) {
          collided = true;
        }
      }
    }
    expect(collided).toBe(true);
  });
});

describe("Wave 3 P2-5 meaningful semantic retrieval", () => {
  test("local-dense ranks synonym/paraphrase above unrelated with zero token overlap", () => {
    const query = localDenseEmbedding(ZERO_OVERLAP_QUERY);
    const related = localDenseEmbedding(
      "buying a used car tips for purchasing a reliable vehicle without overpaying",
    );
    const unrelated = localDenseEmbedding(
      "flour water and patience make a great loaf baking bread",
    );

    expect(cosineSimilarity(query, related)).toBeGreaterThan(
      cosineSimilarity(query, unrelated),
    );
  });

  test("semantic search ranks conceptually related note first (offline, no network)", async () => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("hosted network must not be used for local semantic retrieval");
    }) as unknown as typeof fetch;

    try {
      const storage = new InMemoryVaultStorage();
      await storage.write(USER, "notes/vehicle-shopping.md", RELATED_NOTE);
      await storage.write(USER, "notes/sourdough.md", UNRELATED_NOTE);
      await storage.getSearchIndex().markSearchIndexBackfillComplete(USER);

      // Force embeddings into the index via rebuild path used by search backfill.
      const { rebuildVaultSearchIndex } = await import("./rebuild");
      await rebuildVaultSearchIndex(USER, storage, storage.getSearchIndex(), {
        embeddingsEnabled: true,
      });

      const results = await vaultSearch(
        USER,
        ZERO_OVERLAP_QUERY,
        "semantic",
        5,
        storage,
        { embeddingsEnabled: true },
      );

      expect(results[0]?.path).toBe("notes/vehicle-shopping.md");
      expect(fetchCalls).toBe(0);

      const meta = resolveEmbeddingBackend();
      expect(meta.backend).toBe("local-dense");
      expect(meta.isSemantic).toBe(true);
      expect(meta.isNeuralEmbedding).toBe(false);
      expect(meta.requiresNetwork).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("hybrid RRF recovers synonym note when lexical overlap is zero", () => {
    const related = docFromMarkdown("notes/vehicle-shopping.md", RELATED_NOTE, true);
    const unrelated = docFromMarkdown("notes/sourdough.md", UNRELATED_NOTE, true);

    const results = searchIndexedVaultDocuments([related, unrelated], ZERO_OVERLAP_QUERY, {
      mode: "hybrid",
      limit: 5,
      embeddingsEnabled: true,
      now: 3_000,
    });

    expect(results[0]?.path).toBe("notes/vehicle-shopping.md");
    expect(results[0]?.retrievalMeta?.embeddingBackend).toBe("local-dense");
    expect(results[0]?.retrievalMeta?.fusion).toBe("rrf");
    expect(results[0]?.retrievalMeta?.isSemantic).toBe(true);
  });

  test("query expansion adds synonym terms without inventing network calls", () => {
    const expanded = expandQueryTerms(["automobile", "acquisition"]);
    expect(expanded).toContain("car");
    expect(expanded).toContain("vehicle");
    expect(expanded).toContain("purchase");
    expect(expanded).toContain("buy");
  });

  test("reciprocal rank fusion prefers items strong in either list", () => {
    const fused = reciprocalRankFusion([
      ["a", "b", "c"],
      ["c", "a", "d"],
    ]);
    expect(fused[0]).toBe("a");
    expect(fused).toContain("c");
  });

  test("hash-vector is never advertised as a neural/semantic embedding backend", () => {
    const hashMeta = resolveEmbeddingBackend("hash-vector");
    expect(hashMeta.backend).toBe("hash-vector");
    expect(hashMeta.isSemantic).toBe(false);
    expect(hashMeta.isNeuralEmbedding).toBe(false);

    const denseMeta = resolveEmbeddingBackend("local-dense");
    expect(denseMeta.isSemantic).toBe(true);
    expect(denseMeta.isNeuralEmbedding).toBe(false);
    expect(denseMeta.requiresNetwork).toBe(false);
  });

  test("remote openai-compatible embeddings require explicit consent", async () => {
    const { createRemoteEmbeddingProvider, RemoteEmbeddingConsentError } = await import(
      "./remote-embeddings"
    );

    const provider = createRemoteEmbeddingProvider({
      endpoint: "https://example.test/v1/embeddings",
      apiKey: "sk-test",
      consentGrantedAt: null,
    });

    await expect(provider.embed("private note body")).rejects.toBeInstanceOf(
      RemoteEmbeddingConsentError,
    );
  });

  test("vaultSearch invokes remote embeddings when configured and falls back when unavailable", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "remote-embed-user";
    await storage.write(
      userId,
      "related.md",
      "---\ntitle: Related\ntags: []\ntype: fleeting\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n\nbuy a vehicle\n",
    );
    await storage.write(
      userId,
      "unrelated.md",
      "---\ntitle: Unrelated\ntags: []\ntype: fleeting\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n\norange juice recipe\n",
    );

    let embedCalls = 0;
    const fakeProvider = {
      meta: {
        backend: "remote-openai-compatible" as const,
        model: "fake",
        dimensions: 2,
        isSemantic: true,
        isNeuralEmbedding: true,
        requiresNetwork: true,
        privacy: "remote-with-consent" as const,
      },
      async embed(text: string) {
        embedCalls += 1;
        const lower = text.toLowerCase();
        if (lower.includes("purchase") || lower.includes("vehicle") || lower.includes("buy")) {
          return [1, 0];
        }
        if (lower.includes("orange") || lower.includes("juice")) {
          return [0, 1];
        }
        return [0.9, 0.1];
      },
    };

    const results = await vaultSearch(userId, "purchase vehicle", "hybrid", 5, storage, {
      embeddingsEnabled: true,
      remoteEmbeddingRuntime: {
        settings: {
          localEmbeddingsEnabled: true,
          defaultMode: "hybrid",
          embeddingBackend: "remote-openai-compatible",
          remoteEmbeddings: {
            endpoint: "https://api.openai.com/v1/embeddings",
            consentGrantedAt: new Date().toISOString(),
          },
        },
        provider: fakeProvider,
      },
    });

    expect(embedCalls).toBeGreaterThan(0);
    expect(results[0]?.path).toBe("related.md");

    const fallback = await vaultSearch(userId, "purchase vehicle", "hybrid", 5, storage, {
      embeddingsEnabled: true,
      remoteEmbeddingRuntime: {
        settings: {
          localEmbeddingsEnabled: true,
          defaultMode: "hybrid",
          embeddingBackend: "remote-openai-compatible",
          remoteEmbeddings: {
            endpoint: "https://api.openai.com/v1/embeddings",
            consentGrantedAt: new Date().toISOString(),
          },
        },
        provider: {
          ...fakeProvider,
          async embed() {
            throw new Error("offline");
          },
        },
      },
    });
    // Graceful fallback — still returns local hybrid results without throwing.
    expect(fallback.length).toBeGreaterThan(0);
  });
});
