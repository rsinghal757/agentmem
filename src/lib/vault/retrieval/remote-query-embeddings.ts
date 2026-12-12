/**
 * Query-time remote embedding helpers for semantic / hybrid search.
 * Fail closed on missing consent, SSRF-invalid endpoints, or network errors —
 * callers fall back to local BM25 + local-dense scoring.
 */

import { validatePublicHttpsUrl } from "@/lib/inference/credentials/validate-base-url";
import { cosineSimilarity, type EmbeddingProvider } from "./embeddings";
import {
  createRemoteEmbeddingProvider,
  RemoteEmbeddingConsentError,
} from "./remote-embeddings";
import {
  isRemoteEmbeddingConsentGranted,
  type VaultRetrievalSettings,
} from "./settings";
import type { VaultSearchDocument } from "./types";
import { reciprocalRankFusionScores } from "./rrf";

export type RemoteEmbeddingRuntimeOptions = {
  settings: VaultRetrievalSettings;
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
  /** Injected provider (tests). When set, skips settings/URL construction. */
  provider?: EmbeddingProvider | null;
};

export function tryCreateRemoteEmbeddingProviderFromSettings(
  options: RemoteEmbeddingRuntimeOptions,
): EmbeddingProvider | null {
  if (options.provider) {
    return options.provider;
  }
  if (!isRemoteEmbeddingConsentGranted(options.settings)) {
    return null;
  }
  const endpoint = options.settings.remoteEmbeddings?.endpoint?.trim();
  if (!endpoint) return null;
  const validated = validatePublicHttpsUrl(endpoint);
  if (!validated.ok) {
    return null;
  }
  try {
    return createRemoteEmbeddingProvider({
      endpoint,
      apiKey: options.apiKey,
      consentGrantedAt: options.settings.remoteEmbeddings?.consentGrantedAt ?? null,
      model: options.settings.remoteEmbeddings?.model,
      fetchImpl: options.fetchImpl,
    });
  } catch {
    return null;
  }
}

/**
 * Rank documents by remote cosine similarity to the query.
 * Returns null when remote embeddings are unavailable / fail (caller uses local only).
 */
export async function rankDocumentsWithRemoteEmbeddings(params: {
  docs: VaultSearchDocument[];
  query: string;
  runtime: RemoteEmbeddingRuntimeOptions;
  limit?: number;
}): Promise<{ rankedPaths: string[]; providerInvoked: true } | null> {
  const provider = tryCreateRemoteEmbeddingProviderFromSettings(params.runtime);
  if (!provider) return null;

  try {
    const queryEmbedding = await provider.embed(params.query);
    const scored: Array<{ path: string; score: number }> = [];
    for (const doc of params.docs) {
      const text = doc.corpus || doc.body || doc.path;
      const docEmbedding = await provider.embed(text);
      const score = cosineSimilarity(queryEmbedding, docEmbedding);
      if (score > 0) {
        scored.push({ path: doc.path, score });
      }
    }
    scored.sort(
      (a, b) => b.score - a.score || a.path.localeCompare(b.path),
    );
    const limit = params.limit ?? scored.length;
    return {
      rankedPaths: scored.slice(0, limit).map((entry) => entry.path),
      providerInvoked: true,
    };
  } catch (error) {
    if (error instanceof RemoteEmbeddingConsentError) {
      return null;
    }
    return null;
  }
}

/** RRF-blend a local ranked path list with an optional remote ranked list. */
export function blendLocalAndRemoteRankings(
  localRankedPaths: string[],
  remoteRankedPaths: string[] | null,
): string[] {
  if (!remoteRankedPaths || remoteRankedPaths.length === 0) {
    return localRankedPaths;
  }
  const scores = reciprocalRankFusionScores([
    localRankedPaths,
    remoteRankedPaths,
  ]);
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([path]) => path);
}
