# ADR 003: Local persistence technology

## Status

Proposed

## Problem

Offline vault and chat require durable structured storage in the browser with transactional updates.

## Context

PostgreSQL backs hosted mode today. Phase 2 introduces client-side store. Options in `docs/roadmap/03-local-storage.md`.

## Considered alternatives

1. IndexedDB (Dexie/idb).
2. SQLite WASM + OPFS.
3. File System Access API only.
4. Hybrid IDB + lazy FS sync.

## Chosen approach

**IndexedDB** for MVP local adapter; design storage interface so **SQLite WASM** or Tauri native backend can swap in without UI changes.

## Reasoning

Fastest path to offline MVP; broad browser support; sufficient for moderate vault sizes with incremental indexes.

## Trade-offs

Manual index maintenance; FTS less ergonomic than SQLite FTS5.

## Security implications

Origin-scoped; optional at-rest encryption layer in Phase 8. Request persistent storage; warn on quota.

## Reversibility

Medium — migration tool can dump IDB to SQLite/JSON backup format.