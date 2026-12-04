# Local storage strategy

## Requirements

- Offline CRUD, list, search, graph derivation for vault + chat.
- Transactional writes (note + index + revision + outbox row).
- Survive tab close; tolerate browser eviction with user-visible warnings.
- Encrypt sensitive blobs at rest when vault key is set (Phase 8).
- Import/export compatible with Obsidian folder layout.

## Options evaluated

| Option | Pros | Cons |
|--------|------|------|
| **IndexedDB** (via `idb` or Dexie) | Broad support; async; good for object stores | Quota/eviction; no SQL; manual indexes |
| **SQLite WASM + OPFS** | SQL, joins, FTS5 potential | Larger bundle; OPFS Safari gaps; complexity |
| **File System Access API** | True files on disk | Not universal; poor mobile; permission UX |
| **Tauri + native SQLite** | Best durability | Separate distribution; not Phase 2 blocker |

## Proposed phased choice

**Phase 2 (PR 04)**: IndexedDB as primary store.

- Stores: `notes`, `revisions`, `chatThreads`, `chatMessages`, `searchIndex`, `outbox`, `meta`.
- Request `navigator.storage.persist()` when available; surface `storage.estimate()` in settings.

**Phase 2+ / desktop (ADR 001)**: Optional Tauri shell reusing the same storage **interface**, backing with native SQLite.

**Evaluate SQLite WASM** when any of: vault > ~5k notes, complex revision queries, or FTS requirements exceed hand-rolled IDB indexes — benchmark before switching (ADR 003).

## Schema sketch (logical)

```
VaultMeta { vaultId, createdAt, schemaVersion }
Note { noteId, vaultId, path, markdown, currentRevisionId, createdAt, updatedAt }
Revision { revisionId, noteId, parentRevisionIds[], op, markdown, path, timestamp, meta }
SearchDoc { noteId, title, bodyTokens, tags, path }  // derived
OutboxEntry { id, payloadRef, relayState, attempts, lastError }
```

Path remains user-facing; `noteId` is immutable (ADR 004).

## Indexing

- Incremental: on write, update search doc for that note only.
- Graph: maintain edge table derived from wikilinks on write (avoid full scan like current `graph.ts`).

## Browser limits (reference)

- MDN: storage quotas and eviction — treat persistence as **best effort**.
- Do not claim cloud backup from IDB alone.

## Hosted adapter (retain)

`DatabaseVaultStorage` stays for Railway; must pass same contract tests as local adapter.

## Security

- IDB is origin-scoped; XSS still exfiltrates — threat model in `05-security-and-threat-model.md`.
- At-rest encryption adds defense for device theft, not XSS.

## Open questions

- Single IDB database per origin vs per-vault physical DB.
- Whether chat threads share DB with vault or separate (prefer single DB for atomic export).

## Status

**Proposed** — see ADR 003.