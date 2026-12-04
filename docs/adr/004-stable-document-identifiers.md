# ADR 004: Stable document identifiers

## Status

Proposed

## Problem

Today notes are keyed by `(userId, path)`. Renames break graph node ids, wikilinks by title still work but identity is unstable for sync and agent audit.

## Context

`vault_notes.id` is a serial integer unused in graph APIs. Paths are user-visible.

## Considered alternatives

1. UUID `noteId` immutable; path mutable.
2. Content-hash as id (git-like).
3. Path-only identity (status quo).
4. Nostr event id as note id.

## Chosen approach

Assign **UUID v4 `noteId`** per note at creation; maintain current `path` as display location; sync and revisions reference `noteId`.

## Reasoning

Clear rename/move semantics; aligns with encrypted sync payloads; wikilink resolution can map title → path → noteId over time.

## Trade-offs

Wikilinks in Markdown remain path/title based (Obsidian compatible); need resolver on path change.

## Security implications

Opaque ids in relay tags reduce metadata leakage vs path-based tags.

## Reversibility

Medium — hosted PG migration must backfill UUIDs on export/import.