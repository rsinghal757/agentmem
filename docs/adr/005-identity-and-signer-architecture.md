# ADR 005: Identity and signer architecture

## Status

Proposed

## Problem

Clerk sessions identify hosted users only. 0xMem needs local-only and Nostr identities without sending private keys to servers.

## Context

`requireUserId()` returns Clerk `userId`. NIP-07/46 provide signing. Master spec separates **signing identity** from **vault encryption key** (ADR 006).

## Considered alternatives

1. Clerk only (status quo).
2. Nostr npub only.
3. Layered: `IdentityProvider` with Clerk | local | Nostr implementations.
4. Hosted 0xMem-issued npub (reject — custodial).

## Chosen approach

**Identity provider abstraction** supporting: Clerk (hosted), anonymous local profile, Nostr pubkey via NIP-07 / NIP-46 / locally generated key with export warning.

Private signing keys never sent to 0xMem backend.

## Reasoning

Incremental migration; users can add Nostr without losing hosted login during transition.

## Trade-offs

Multiple identity types complicate settings and migration UX.

## Security implications

Local key generation requires secure randomness and clear loss warnings. Prefer extension/remote signer when available.

## Reversibility

High — Clerk remains adapter until explicitly removed.