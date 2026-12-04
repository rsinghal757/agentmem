# ADR 008: Revision and conflict resolution

## Status

Proposed

## Problem

Concurrent edits on multiple devices must not silently lose work. Current system last-writes on path with no history.

## Context

Master spec prefers revision DAG over CRDT for MVP. Yjs documented for optional future collaborative editing.

## Considered alternatives

1. Revision DAG + manual/automatic merge when unambiguous.
2. CRDT (Yjs) per note.
3. Last-write-wins (reject).
4. Operational transform on Markdown (complex).

## Chosen approach

Every commit creates a **revision** with `parentRevisionIds[]`. On divergent parents, preserve branches; auto-merge only for non-overlapping edits; UI for compare/resolve; publish merge revision referencing both parents.

Deletes as tombstone revisions.

## Reasoning

Predictable semantics; fits encrypted immutable Nostr events.

## Trade-offs

Merge UX burden on users for conflicting prose edits.

## Security implications

Reject forged parent pointers after signature + author validation.

## Reversibility

Can add CRDT layer later per-note without breaking export Markdown.