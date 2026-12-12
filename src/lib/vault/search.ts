import type { VaultSearchResult, VaultStorage } from "@/types/vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { readVaultNoteForAggregate } from "@/lib/vault/safe-vault-read";
import { VaultServerEncryptedNoteError } from "@/lib/vault/server/vault-encryption-errors";
import { parseFrontmatter, extractBody } from "./markdown";
import { ensureVaultSearchIndexReady } from "./retrieval/search-index-backfill";
import { searchIndexedVaultDocuments } from "./retrieval/search-from-index";
import {
  blendLocalAndRemoteRankings,
  rankDocumentsWithRemoteEmbeddings,
} from "./retrieval/remote-query-embeddings";
import { readVaultRetrievalSettings } from "./retrieval/settings";
import { queryTermsFromSearchQuery } from "./retrieval/tokenize";
import type { VaultSearchMode, VaultSearchOptions } from "./retrieval/types";
import { getSearchIndexFromStorage } from "./retrieval/index-sync";

export type { VaultSearchMode };

/**
 * Search the vault using an incremental index when available, otherwise full scan.
 * Semantic and hybrid modes use local-dense (or legacy hash-vector) embeddings by
 * default. When a consented remote embedding endpoint is configured (and online),
 * remote vectors are blended via RRF; failures fall back to local BM25 + local-dense.
 */
export async function vaultSearch(
  userId: string,
  query: string,
  mode: VaultSearchMode = "fulltext",
  limit: number = 5,
  storage: VaultStorage,
  options: VaultSearchOptions = {},
): Promise<VaultSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const index = options.index ?? getSearchIndexFromStorage(storage);
  if (index) {
    const wantsEmbeddings =
      options.embeddingsEnabled && (mode === "semantic" || mode === "hybrid");

    await ensureVaultSearchIndexReady(userId, storage, index, { wantsEmbeddings });

    const docs = await index.listForUser(userId);

    const localResults = searchIndexedVaultDocuments(docs, trimmed, {
      ...options,
      mode,
      limit: Math.max(limit * 3, limit),
      embeddingsEnabled: wantsEmbeddings,
    });

    if (!wantsEmbeddings) {
      return localResults.slice(0, limit);
    }

    const runtime =
      options.remoteEmbeddingRuntime ??
      ({
        settings: readVaultRetrievalSettings(),
      } as const);

    const remote = await rankDocumentsWithRemoteEmbeddings({
      docs,
      query: trimmed,
      runtime,
      limit: Math.max(limit * 3, limit),
    });

    if (!remote) {
      return localResults.slice(0, limit);
    }

    const blendedPaths = blendLocalAndRemoteRankings(
      localResults.map((r) => r.path),
      remote.rankedPaths,
    );
    const byPath = new Map(localResults.map((r) => [r.path, r]));
    // Prefer local result metadata; append remote-only hits with a minimal stub from docs.
    const out: VaultSearchResult[] = [];
    for (const path of blendedPaths) {
      const existing = byPath.get(path);
      if (existing) {
        out.push(existing);
      } else {
        const doc = docs.find((d) => d.path === path);
        if (!doc) continue;
        out.push({
          path: doc.path,
          title: doc.title,
          tags: doc.tags,
          type: doc.type,
          snippet: doc.body.slice(0, 160),
          similarity: 0.5,
          retrievalMeta: {
            embeddingBackend: "remote-openai-compatible",
            fusion: "rrf",
            isSemantic: true,
            isNeuralEmbedding: true,
          },
        });
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  if (mode === "semantic" || mode === "hybrid") {
    return fulltextSearch(userId, trimmed, limit, storage);
  }

  return fulltextSearch(userId, trimmed, limit, storage);
}

/** Count non-overlapping occurrences of `term` in `text` (case-insensitive). */
export function countTermOccurrences(text: string, term: string): number {
  if (!term) return 0;
  const lowerText = text.toLowerCase();
  const lowerTerm = term.toLowerCase();
  let count = 0;
  let index = 0;
  while ((index = lowerText.indexOf(lowerTerm, index)) !== -1) {
    count += 1;
    index += lowerTerm.length;
  }
  return count;
}

/** Full-text search across all vault files (legacy scan path). */
async function fulltextSearch(
  userId: string,
  query: string,
  limit: number,
  storage: VaultStorage,
): Promise<VaultSearchResult[]> {
  const allFiles = await storage.list(userId, "", true);
  const mdFiles = allFiles.filter((f) => f.endsWith(".md"));
  const results: VaultSearchResult[] = [];
  const queryLower = query.toLowerCase();
  const queryTerms = queryTermsFromSearchQuery(query);

  for (const filePath of mdFiles) {
    let content: string | null = null;
    try {
      const read = await readVaultNoteForAggregate(storage, userId, filePath);
      if (read.kind === "encrypted_locked" || read.kind === "missing") continue;
      content = read.content;
    } catch (error) {
      if (error instanceof VaultServerEncryptedNoteError) continue;
      throw error;
    }
    if (content === null || isEncryptedNoteEnvelope(content)) continue;

    const frontmatter = parseFrontmatter(content);
    const body = extractBody(content);
    const contentLower = content.toLowerCase();

    let score = 0;

    if (frontmatter?.title?.toLowerCase().includes(queryLower)) {
      score += 10;
    }

    if (frontmatter?.tags?.some((tag) => tag.toLowerCase().includes(queryLower))) {
      score += 5;
    }

    for (const term of queryTerms) {
      score += countTermOccurrences(contentLower, term);
    }

    if (score === 0 && queryLower && contentLower.includes(queryLower)) {
      score += countTermOccurrences(contentLower, queryLower) || 1;
    }

    if (score > 0) {
      const snippet = extractSnippet(body, queryTerms[0] || query);

      results.push({
        path: filePath,
        title: frontmatter?.title || null,
        tags: frontmatter?.tags || [],
        type: frontmatter?.type || null,
        snippet,
        similarity: score / 20,
      });
    }
  }

  results.sort((a, b) => (b.similarity || 0) - (a.similarity || 0));

  return results.slice(0, limit);
}

/** Extract a text snippet around the first occurrence of a search term */
function extractSnippet(
  body: string,
  term: string,
  contextChars: number = 100,
): string {
  const lowerBody = body.toLowerCase();
  const lowerTerm = term.toLowerCase();
  const index = lowerBody.indexOf(lowerTerm);

  if (index === -1) {
    return body.slice(0, contextChars * 2) + (body.length > contextChars * 2 ? "..." : "");
  }

  const start = Math.max(0, index - contextChars);
  const end = Math.min(body.length, index + term.length + contextChars);
  let snippet = body.slice(start, end);

  if (start > 0) snippet = "..." + snippet;
  if (end < body.length) snippet = snippet + "...";

  return snippet;
}