import type { VaultSearchResult } from "@/types/vault";
import { buildBm25Index, rankByBm25 } from "./bm25";
import {
  DEFAULT_EMBEDDING_BACKEND,
  embedTextLocal,
  type EmbeddingBackendId,
} from "./embeddings";
import { reciprocalRankFusionScores } from "./rrf";
import {
  buildRetrievalMeta,
  buildSearchResult,
  computeBacklinkCounts,
  expandedQueryTermsFromQuery,
  queryTermsFromQuery,
  scoreSearchDocument,
} from "./scoring";
import type { VaultSearchDocument, VaultSearchMode, VaultSearchOptions } from "./types";

export interface SearchIndexedVaultOptions extends VaultSearchOptions {
  mode: VaultSearchMode;
  limit: number;
}

/** Rank vault search documents without scanning raw note storage. */
export function searchIndexedVaultDocuments(
  docs: VaultSearchDocument[],
  query: string,
  options: SearchIndexedVaultOptions,
): VaultSearchResult[] {
  const trimmed = query.trim();
  if (!trimmed || docs.length === 0) return [];

  const queryTerms = queryTermsFromQuery(trimmed);
  const expandedTerms = expandedQueryTermsFromQuery(trimmed);
  const queryLower = trimmed.toLowerCase();
  const now = options.now ?? Date.now();
  const backlinkCounts = computeBacklinkCounts(docs);

  const updatedAts = docs.map((doc) => doc.updatedAt);
  const maxUpdatedAt = Math.max(...updatedAts, now);
  const minUpdatedAt = Math.min(...updatedAts, maxUpdatedAt);
  const embeddingsAvailable = Boolean(
    options.embeddingsEnabled && docs.some((doc) => doc.embedding && doc.embedding.length > 0),
  );

  const activeBackend: EmbeddingBackendId | "none" = embeddingsAvailable
    ? (docs.find((d) => d.embeddingBackend)?.embeddingBackend ?? DEFAULT_EMBEDDING_BACKEND)
    : "none";

  const queryEmbedding =
    embeddingsAvailable && activeBackend !== "none"
      ? embedTextLocal(
          queryLower,
          activeBackend === "hash-vector" ? "hash-vector" : "local-dense",
        )
      : undefined;

  const scored = docs.map((doc) => {
    const breakdown = scoreSearchDocument({
      doc,
      query: trimmed,
      queryTerms,
      expandedTerms,
      queryLower,
      mode: options.mode,
      embeddingsAvailable,
      now,
      contextPath: options.contextPath,
      maxUpdatedAt,
      minUpdatedAt,
      backlinkCounts,
      queryEmbedding,
      embeddingBackend: activeBackend,
    });
    return { doc, breakdown };
  });

  if (options.mode === "hybrid" && embeddingsAvailable) {
    return rankHybridRrf(scored, queryTerms, expandedTerms, options.limit, activeBackend);
  }

  const filtered = scored.filter((entry) => entry.breakdown.score > 0);
  filtered.sort((a, b) => b.breakdown.score - a.breakdown.score);

  const maxScore = filtered[0]?.breakdown.score ?? 1;
  const fusion =
    options.mode === "semantic" && embeddingsAvailable
      ? "semantic-only"
      : options.mode === "fulltext" || !embeddingsAvailable
        ? "lexical-only"
        : "weighted";

  return filtered.slice(0, options.limit).map((entry) =>
    buildSearchResult(
      entry.doc,
      queryTerms,
      entry.breakdown,
      maxScore,
      buildRetrievalMeta(activeBackend, fusion),
    ),
  );
}

function rankHybridRrf(
  scored: Array<{
    doc: VaultSearchDocument;
    breakdown: ReturnType<typeof scoreSearchDocument>;
  }>,
  queryTerms: string[],
  expandedTerms: string[],
  limit: number,
  embeddingBackend: EmbeddingBackendId | "none",
): VaultSearchResult[] {
  const bm25Index = buildBm25Index(
    scored.map((entry) => ({ path: entry.doc.path, corpus: entry.doc.corpus })),
  );
  // Prefer expanded terms for BM25 so synonym queries get lexical signal.
  const bm25Ranked = rankByBm25(bm25Index, expandedTerms.length > 0 ? expandedTerms : queryTerms)
    .filter((entry) => entry.score > 0)
    .map((entry) => entry.path);

  const denseRanked = [...scored]
    .filter((entry) => entry.breakdown.semanticScore > 0)
    .sort(
      (a, b) =>
        b.breakdown.semanticScore - a.breakdown.semanticScore ||
        a.doc.path.localeCompare(b.doc.path),
    )
    .map((entry) => entry.doc.path);

  const lexicalFallback = [...scored]
    .filter((entry) => entry.breakdown.fulltextScore > 0)
    .sort(
      (a, b) =>
        b.breakdown.fulltextScore - a.breakdown.fulltextScore ||
        a.doc.path.localeCompare(b.doc.path),
    )
    .map((entry) => entry.doc.path);

  const lexicalList = bm25Ranked.length > 0 ? bm25Ranked : lexicalFallback;
  const lists = [lexicalList, denseRanked].filter((list) => list.length > 0);
  if (lists.length === 0) return [];

  const fusedScores = reciprocalRankFusionScores(lists);
  const byPath = new Map(scored.map((entry) => [entry.doc.path, entry]));

  const ordered = [...fusedScores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([path, rrfScore]) => {
      const entry = byPath.get(path)!;
      return {
        ...entry,
        breakdown: {
          ...entry.breakdown,
          bm25Score: entry.breakdown.bm25Score,
          score: rrfScore,
        },
      };
    })
    .filter((entry) => entry.breakdown.score > 0);

  const maxScore = ordered[0]?.breakdown.score ?? 1;
  const meta = buildRetrievalMeta(embeddingBackend, "rrf");

  return ordered.slice(0, limit).map((entry) =>
    buildSearchResult(entry.doc, queryTerms, entry.breakdown, maxScore, meta),
  );
}
