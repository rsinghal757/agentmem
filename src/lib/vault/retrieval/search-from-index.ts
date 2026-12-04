import type { VaultSearchResult } from "@/types/vault";
import {
  buildSearchResult,
  computeBacklinkCounts,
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
  const queryLower = trimmed.toLowerCase();
  const now = options.now ?? Date.now();
  const backlinkCounts = computeBacklinkCounts(docs);

  const updatedAts = docs.map((doc) => doc.updatedAt);
  const maxUpdatedAt = Math.max(...updatedAts, now);
  const minUpdatedAt = Math.min(...updatedAts, maxUpdatedAt);
  const embeddingsAvailable = Boolean(
    options.embeddingsEnabled && docs.some((doc) => doc.embedding && doc.embedding.length > 0),
  );

  const scored = docs
    .map((doc) => {
      const breakdown = scoreSearchDocument({
        doc,
        query: trimmed,
        queryTerms,
        queryLower,
        mode: options.mode,
        embeddingsAvailable,
        now,
        contextPath: options.contextPath,
        maxUpdatedAt,
        minUpdatedAt,
        backlinkCounts,
      });
      return { doc, breakdown };
    })
    .filter((entry) => entry.breakdown.score > 0);

  scored.sort((a, b) => b.breakdown.score - a.breakdown.score);

  const maxScore = scored[0]?.breakdown.score ?? 1;

  return scored.slice(0, options.limit).map((entry) =>
    buildSearchResult(entry.doc, queryTerms, entry.breakdown, maxScore),
  );
}