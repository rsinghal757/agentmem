# ADR 007: Nostr event format

## Status

Proposed

## Problem

Need a versioned, relay-compatible encoding for private note revisions without cleartext metadata leakage.

## Context

NIP-78 defines kinds `78` (normal) and `30078` (addressable) for app-specific data with NIP-42 AUTH recommendation. See `docs/roadmap/04-nostr-protocol.md`.

## Considered alternatives

1. NIP-78 kind 78 immutable revisions + optional 30078 head manifest.
2. Replaceable kind 30078 only (reject — loses history on relays).
3. NIP-54 public wiki kinds for private data (reject).
4. Custom relay protocol (reject).

## Chosen approach

**Kind 78** events for each immutable revision; **optional kind 30078** for latest manifest per note/vault; **NIP-44** encrypted `content`; opaque `d`/`k`/`n`/`r` tags without titles/paths in cleartext.

Schema version field inside decrypted JSON.

## Reasoning

Aligns with NIP-78 intent for private app data; immutable events support DAG sync.

## Trade-offs

Higher event volume than snapshot-only designs.

## Security implications

Relay operators still see timing and pubkey correlation. Validate signatures and schema before merge.

## Reversibility

New schema versions can coexist with parsers ignoring unknown versions.