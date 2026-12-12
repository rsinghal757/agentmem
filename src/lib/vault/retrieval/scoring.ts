import type { VaultSearchResult, VaultSearchRetrievalMeta } from "@/types/vault";
import { countTermOccurrences } from "@/lib/vault/search";
import {
  cosineSimilarity,
  embedTextLocal,
  resolveEmbeddingBackend,
  type EmbeddingBackendId,
} from "./embeddings";
import { expandQueryTerms } from "./query-expansion";
import { queryTermsFromSearchQuery } from "./tokenize";
import type { VaultSearchDocument, VaultSearchMode } from "./types";

export interface ScoreDocumentInput {
  doc: VaultSearchDocument;
  query: string;
  queryTerms: string[];
  /** Synonym-expanded terms for light lexical boosts in semantic/hybrid. */
  expandedTerms?: string[];
  queryLower: string;
  mode: VaultSearchMode;
  /** When false, semantic/hybrid modes fall back to lexical scoring. */
  embeddingsAvailable: boolean;
  now: number;
  contextPath?: string;
  maxUpdatedAt: number;
  minUpdatedAt: number;
  backlinkCounts: Map<string, number>;
  /** Query embedding matching document embedding backend/dims. */
  queryEmbedding?: number[];
  embeddingBackend?: EmbeddingBackendId | "none";
}

export interface ScoredDocument {
  score: number;
  fulltextScore: number;
  semanticScore: number;
  recencyScore: number;
  graphScore: number;
  bm25Score: number;
}

const WEIGHT_FULLTEXT = 0.55;
const WEIGHT_SEMANTIC = 0.3;
const WEIGHT_RECENCY = 0.1;
const WEIGHT_GRAPH = 0.05;

export function scoreSearchDocument(input: ScoreDocumentInput): ScoredDocument {
  const { doc, queryLower, queryTerms, mode, now, contextPath } = input;
  const expandedTerms = input.expandedTerms ?? queryTerms;

  let fulltextScore = 0;

  if (doc.title?.toLowerCase().includes(queryLower)) {
    fulltextScore += 10;
  }

  if (doc.path.toLowerCase().includes(queryLower)) {
    fulltextScore += 12;
  }

  if (doc.tags.some((tag) => tag.toLowerCase().includes(queryLower))) {
    fulltextScore += 5;
  }

  const headings = doc.headings ?? [];
  if (headings.some((heading) => heading.toLowerCase().includes(queryLower))) {
    fulltextScore += 8;
  }

  for (const term of queryTerms) {
    fulltextScore += countTermOccurrences(doc.corpus, term);
    if (doc.path.toLowerCase().includes(term)) {
      fulltextScore += 4;
    }
    if (headings.some((heading) => heading.toLowerCase().includes(term))) {
      fulltextScore += 3;
    }
  }

  // Light synonym expansion boost (does not replace BM25 / dense ranks).
  if (mode === "semantic" || mode === "hybrid") {
    for (const term of expandedTerms) {
      if (queryTerms.includes(term)) continue;
      const hits = countTermOccurrences(doc.corpus, term);
      if (hits > 0) fulltextScore += Math.min(hits, 3) * 0.75;
    }
  }

  if (fulltextScore === 0 && queryLower.length > 0 && doc.corpus.includes(queryLower)) {
    fulltextScore += countTermOccurrences(doc.corpus, queryLower) || 1;
  }

  let semanticScore = 0;
  const useEmbeddings =
    input.embeddingsAvailable &&
    (mode === "semantic" || mode === "hybrid") &&
    Boolean(doc.embedding);
  if (useEmbeddings) {
    const backend: EmbeddingBackendId =
      doc.embeddingBackend === "hash-vector" ? "hash-vector" : "local-dense";
    const queryEmbedding =
      input.queryEmbedding && input.queryEmbedding.length === doc.embedding!.length
        ? input.queryEmbedding
        : embedTextLocal(queryLower, backend);
    semanticScore = cosineSimilarity(queryEmbedding, doc.embedding!);
  }

  const span =
    input.maxUpdatedAt > input.minUpdatedAt
      ? input.maxUpdatedAt - input.minUpdatedAt
      : 1;
  const recencyScore = (doc.updatedAt - input.minUpdatedAt) / span;

  let graphScore = 0;
  if (contextPath) {
    const contextName =
      contextPath.split("/").pop()?.replace(".md", "") ?? contextPath;
    if (doc.wikilinks.some((link) => link === contextName || link === contextPath)) {
      graphScore += 0.5;
    }
  }

  const backlinks = input.backlinkCounts.get(doc.path) ?? 0;
  graphScore += Math.min(backlinks / 10, 0.3);

  const combined =
    mode === "fulltext" || (mode === "semantic" && !input.embeddingsAvailable)
      ? fulltextScore
      : mode === "semantic"
        ? semanticScore * 20 + recencyScore * 2 + fulltextScore
        : WEIGHT_FULLTEXT * fulltextScore +
          (input.embeddingsAvailable
            ? WEIGHT_SEMANTIC * semanticScore * 20
            : 0) +
          WEIGHT_RECENCY * recencyScore * 5 +
          WEIGHT_GRAPH * graphScore * 5;

  return {
    score: combined,
    fulltextScore,
    semanticScore,
    recencyScore,
    graphScore,
    bm25Score: 0,
  };
}

export function buildSearchResult(
  doc: VaultSearchDocument,
  queryTerms: string[],
  scored: ScoredDocument,
  maxScore: number,
  retrievalMeta?: VaultSearchRetrievalMeta,
): VaultSearchResult {
  const primaryTerm = queryTerms[0] ?? "";
  const snippetSource =
    extractSnippet(doc.body, primaryTerm) ||
    extractSnippet((doc.headings ?? []).join(" · "), primaryTerm) ||
    doc.path;
  const snippet = snippetSource;
  const normalized =
    maxScore > 0 ? Math.min(scored.score / maxScore, 1) : scored.score > 0 ? 0.5 : 0;

  return {
    path: doc.path,
    title: doc.title,
    tags: doc.tags,
    type: doc.type,
    snippet,
    similarity: normalized,
    retrievalMeta,
  };
}

export function buildRetrievalMeta(
  embeddingBackend: EmbeddingBackendId | "none",
  fusion: VaultSearchRetrievalMeta["fusion"],
): VaultSearchRetrievalMeta {
  if (embeddingBackend === "none") {
    return {
      embeddingBackend: "none",
      fusion: fusion ?? "lexical-only",
      isSemantic: false,
      isNeuralEmbedding: false,
    };
  }
  const meta = resolveEmbeddingBackend(embeddingBackend);
  return {
    embeddingBackend,
    fusion,
    isSemantic: meta.isSemantic,
    isNeuralEmbedding: meta.isNeuralEmbedding,
  };
}

export function extractSnippet(
  body: string,
  term: string,
  contextChars: number = 100,
): string {
  if (!term) {
    return body.slice(0, contextChars * 2) + (body.length > contextChars * 2 ? "..." : "");
  }

  const lowerBody = body.toLowerCase();
  const lowerTerm = term.toLowerCase();
  const index = lowerBody.indexOf(lowerTerm);

  if (index === -1) {
    return body.slice(0, contextChars * 2) + (body.length > contextChars * 2 ? "..." : "");
  }

  const start = Math.max(0, index - contextChars);
  const end = Math.min(body.length, index + term.length + contextChars);
  let snippet = body.slice(start, end);

  if (start > 0) snippet = `...${snippet}`;
  if (end < body.length) snippet = `${snippet}...`;

  return snippet;
}

export function queryTermsFromQuery(query: string): string[] {
  return queryTermsFromSearchQuery(query);
}

export function expandedQueryTermsFromQuery(query: string): string[] {
  return expandQueryTerms(queryTermsFromSearchQuery(query));
}

export function computeBacklinkCounts(docs: VaultSearchDocument[]): Map<string, number> {
  const counts = new Map<string, number>();
  const pathSet = new Set(docs.map((doc) => doc.path));
  const nameToPath = new Map<string, string>();
  for (const doc of docs) {
    const base = doc.path.split("/").pop()?.replace(".md", "");
    if (base) nameToPath.set(base, doc.path);
  }

  for (const doc of docs) {
    for (const link of doc.wikilinks) {
      const target =
        nameToPath.get(link) ??
        (pathSet.has(link) ? link : pathSet.has(`${link}.md`) ? `${link}.md` : null);
      if (target) {
        counts.set(target, (counts.get(target) ?? 0) + 1);
      }
    }
  }

  return counts;
}
