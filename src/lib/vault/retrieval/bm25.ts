import { tokenizeForSearch } from "./tokenize";

const BM25_K1 = 1.2;
const BM25_B = 0.75;

export interface Bm25DocumentStats {
  path: string;
  /** term → tf */
  termFrequency: Map<string, number>;
  tokenCount: number;
}

export interface Bm25Index {
  docs: Bm25DocumentStats[];
  /** term → document frequency */
  documentFrequency: Map<string, number>;
  avgDocLength: number;
  docCount: number;
}

/** Build BM25 statistics over a set of corpora. */
export function buildBm25Index(
  docs: Array<{ path: string; corpus: string }>,
): Bm25Index {
  const stats: Bm25DocumentStats[] = [];
  const documentFrequency = new Map<string, number>();
  let totalTokens = 0;

  for (const doc of docs) {
    const tokens = tokenizeForSearch(doc.corpus);
    const termFrequency = new Map<string, number>();
    for (const token of tokens) {
      termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);
    }
    for (const term of termFrequency.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
    stats.push({
      path: doc.path,
      termFrequency,
      tokenCount: tokens.length,
    });
    totalTokens += tokens.length;
  }

  return {
    docs: stats,
    documentFrequency,
    avgDocLength: stats.length > 0 ? totalTokens / stats.length : 0,
    docCount: stats.length,
  };
}

/** Okapi BM25 score for query terms against one document. */
export function bm25Score(
  index: Bm25Index,
  doc: Bm25DocumentStats,
  queryTerms: string[],
): number {
  if (index.docCount === 0 || queryTerms.length === 0) return 0;

  let score = 0;
  const avgdl = index.avgDocLength || 1;

  for (const term of queryTerms) {
    const tf = doc.termFrequency.get(term) ?? 0;
    if (tf === 0) continue;
    const df = index.documentFrequency.get(term) ?? 0;
    const idf = Math.log(1 + (index.docCount - df + 0.5) / (df + 0.5));
    const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.tokenCount / avgdl));
    score += idf * ((tf * (BM25_K1 + 1)) / denom);
  }

  return score;
}

/** Rank document paths by BM25 descending. */
export function rankByBm25(
  index: Bm25Index,
  queryTerms: string[],
): Array<{ path: string; score: number }> {
  const scored = index.docs.map((doc) => ({
    path: doc.path,
    score: bm25Score(index, doc, queryTerms),
  }));
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored;
}
