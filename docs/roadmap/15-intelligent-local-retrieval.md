# PR 15 — Intelligent local retrieval

> **Status:** Implemented on branch `cursor/intelligent-local-retrieval-f8a5` → `dev`.

## Problem

Vault search and agent `vault_search` scanned every note on each query. Local-first mode (IndexedDB) needs incremental indexing, safer ranking, and optional on-device “semantic” retrieval without sending note bodies to remote embedding APIs.

## Scope

- Derived **search documents** (title, tags, type, corpus, wikilinks, recency, optional local embeddings).
- **Incremental index** maintained on vault write/delete:
  - IndexedDB `search_docs` store (IDB v2).
  - Hosted PostgreSQL derived columns (`search_body`, `embedding_json`) via migration `0005_vault_search_index.sql` (numbered after PR 07’s planned `0004_nostr_identity`).
- **Search modes**: `fulltext`, `semantic` (local feature-hash embeddings), `hybrid` (weighted blend + recency + light graph signal).
- **Backfill**: `rebuildVaultSearchIndex` when index empty.
- **Settings** (browser): `agentmem:vault-retrieval-settings` toggles local embeddings default-off.

Out of scope: remote embedding providers, pgvector, graph store rewrite (PR 06+), Nostr (PR 07).

## Acceptance criteria

| # | Criterion | Verification |
|---|-----------|--------------|
| 1 | Incremental index updates on write/delete (local IDB) | `src/lib/vault/retrieval/search-index.test.ts` |
| 2 | Search uses index without per-note reads when indexed | `search-index.test.ts` read-count proxy |
| 3 | Fulltext ranking preserved for typical queries | Contract + search tests |
| 4 | Semantic/hybrid modes use **local** embeddings only | `embeddings.test.ts`, no network in tests |
| 5 | Hosted writes maintain derived columns | `DatabaseVaultStorage.write` + migration 0005 |
| 6 | API accepts `hybrid` mode | `src/app/api/vault/search/route.ts` |
| 7 | Regex-safe query handling unchanged | `search-regex.test.ts` |

## Rollback

- Revert migration 0005 (columns nullable; safe to leave empty).
- IDB v2 `search_docs` ignored if code rolled back to v1 (notes store unaffected).