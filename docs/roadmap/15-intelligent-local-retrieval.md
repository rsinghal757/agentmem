# PR 15 — Intelligent local retrieval

> **Status:** Implemented on branch `cursor/intelligent-local-retrieval-f8a5` → `dev`.  
> **Wave 3 / P2-5:** Meaningful semantic retrieval beyond token hashing on `cursor/semantic-retrieval-p2-5-8492`.

## Problem

Vault search and agent `vault_search` scanned every note on each query. Local-first mode (IndexedDB) needs incremental indexing, safer ranking, and optional on-device “semantic” retrieval without sending note bodies to remote embedding APIs.

Naive feature-hash (“hash-vector”) bag-of-words embeddings cannot retrieve conceptually related notes when the query and note share **zero exact tokens**, and can falsely conflate unrelated tokens via hash collisions. They must never be advertised as neural embeddings.

## Scope

- Derived **search documents** (title, tags, type, corpus, wikilinks, recency, optional embeddings).
- **Incremental index** maintained on vault write/delete:
  - IndexedDB `search_docs` store (IDB v2+; search index version **3** after P2-5 embedding format change).
  - Hosted PostgreSQL derived columns (`search_body`, `embedding_json`) via migration `0005_vault_search_index.sql`.
- **Search modes**: `fulltext`, `semantic` (local-dense concept embeddings), `hybrid` (BM25 + dense **RRF** + recency + light graph signal).
- **Embedding backends** (explicit telemetry via `retrievalMeta`):
  - `local-dense` (default when embeddings enabled) — offline concept-lexicon dense vectors + residual n-grams; **isSemantic: true**, **isNeuralEmbedding: false**.
  - `hash-vector` — legacy FNV feature-hash bag-of-words; **isSemantic: false** (never claimed as neural).
  - `remote-openai-compatible` — pluggable `/v1/embeddings` with **explicit consent** (fail closed); never silent.
- **Query expansion** via offline synonym lexicon (feeds BM25 in hybrid).
- **Remote embeddings (optional):** when `embeddingBackend=remote-openai-compatible` with explicit consent and a public https endpoint, query-time remote vectors are blended via RRF; offline / failure falls back to local BM25 + local-dense. In-browser neural/WebGPU/WASM weights remain deferred.
- **Backfill**: `rebuildVaultSearchIndex` when index empty / version mismatch.
- **Settings** (browser): `agentmem:vault-retrieval-settings` toggles embeddings (default-off), backend, remote consent.

## Acceptance criteria

| # | Criterion | Verification |
|---|-----------|--------------|
| 1 | Incremental index updates on write/delete (local IDB) | `src/lib/vault/retrieval/search-index.test.ts` |
| 2 | Search uses index without per-note reads when indexed | `search-index.test.ts` read-count proxy |
| 3 | Fulltext ranking preserved for typical queries | Contract + search tests |
| 4 | Semantic/hybrid use local-dense by default; hash-vector not advertised as neural | `embeddings.test.ts`, `semantic-retrieval.test.ts` |
| 5 | Zero-overlap synonym queries rank related notes above unrelated (offline) | `semantic-retrieval.test.ts` |
| 6 | Hybrid uses BM25 + dense RRF with `retrievalMeta.fusion === "rrf"` | `semantic-retrieval.test.ts` |
| 7 | Remote embeddings fail closed without consent | `semantic-retrieval.test.ts` |
| 8 | Hosted writes maintain derived columns | `DatabaseVaultStorage.write` + migration 0005 |
| 9 | API accepts `hybrid` mode | `src/app/api/vault/search/route.ts` |
| 10 | Regex-safe query handling unchanged | `search-regex.test.ts` |

## Rollback

- Revert migration 0005 (columns nullable; safe to leave empty).
- IDB `search_docs` ignored if code rolled back (notes store unaffected).
- Search index version bump triggers re-backfill on next ready check.
