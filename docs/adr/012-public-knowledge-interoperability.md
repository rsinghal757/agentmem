# ADR 012: Public knowledge interoperability

## Status

Proposed

## Problem

Post-MVP users may publish selected notes and reference external knowledge on Nostr without exposing private vaults.

## Context

Phase 7 in master spec: NIP-23, NIP-54, NIP-19. Private sync uses NIP-78 + encryption (ADR 007).

## Considered alternatives

1. Separate publish pipeline producing public events from explicit snapshots.
2. Mirror private note edits to public automatically (reject).
3. Federated wiki only inside 0xMem (reject interop goal).

## Chosen approach

**Dual representation**: private vault note remains local/encrypted; **publish** creates distinct public artifact (kinds per NIP-23/54) with user confirmation each time. Editing private note does not republish.

Fetched public content treated as untrusted (like imported Markdown).

## Reasoning

Prevents accidental disclosure; supports open ecosystem later.

## Trade-offs

Stale public copies; deletion requests cannot guarantee global removal.

## Security implications

Warn users on publish permanence; no private keys in public events.

## Reversibility

Feature-flagged module; MVP unaffected.