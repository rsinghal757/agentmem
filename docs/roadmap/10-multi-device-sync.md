# 0xMem PR 10 — Multi-device synchronisation

**Status:** Implemented (branch `cursor/pr-10-multi-device-sync-e6d4`)  
**Depends on:** PR 09 relay outbox (#70)  
**ADR:** [007-nostr-event-format](../adr/007-nostr-event-format.md), [008-revision-and-conflict-resolution](../adr/008-revision-and-conflict-resolution.md)

## Objective

Production-grade **incremental** multi-device sync on top of the PR 09 outbox and relay ingest layer: cold-start hydration, durable per-relay cursors, coordinated flush/pull lifecycle, divergence metadata for PR 11, UI status, and a deterministic two-device E2E harness.

## Architecture

```mermaid
flowchart LR
  subgraph device [Browser device]
    WS[Workspace writes]
    OB[Outbox IDB]
    CR[Sync cursors IDB v9]
    VC[Vault IDB]
    LC[Relay sync lifecycle]
    CO[runRelaySyncCycle]
    WS --> OB
    LC --> CO
    CO --> OB
    CO --> CR
    CO --> VC
  end
  CO <--> REL[Nostr relays]
```

### Sync cycle (`runRelaySyncCycle`)

1. Reconcile signer-derived `vaultId` (rekey outbox + reset cursors on identity change).
2. Ancestor outbox backfill (unchanged from PR 09).
3. Flush outbox to all configured relays.
4. **Per-relay REQ** with cursor-derived `since` (or full history until `hydrated`).
5. Decrypt, dedupe by event id, ingest batch (topological multi-pass).
6. Update per-relay cursor (`lastSeenCreatedAt`, `hydrated`).
7. Flush outbox again (catch inbound-triggered side effects).
8. Publish runtime snapshot (pending outbox, archived branch counts).

**Concurrency:** `navigator.locks` name `agentmem-relay-sync-cycle` plus in-flight single-flight guard in `relay-sync-lifecycle.ts`. Outbox retry scheduler keeps its own lock (PR 09).

### Cursor / checkpoint design (IDB v9 `sync_cursors`)

| Field | Purpose |
|-------|---------|
| `(userId, vaultId, relayUrl)` | Primary key |
| `lastSeenCreatedAt` | Max Nostr `created_at` seen from that relay |
| `hydrated` | First full-history pull completed for this relay |
| Overlap window | `since = lastSeenCreatedAt - 120s` |

Cold start / new device: any relay without `hydrated` triggers full-history pull (no `since`). Reconnects use overlap to tolerate skew and out-of-order delivery; ingest remains idempotent on `revisionId`.

**Full reconciliation:** Revision events use `created_at` from the original revision timestamp (not relay publish time), so offline edits can fall outside the 120s overlap once cursors advance. `sync_cursors` also stores `vault_reconcile_meta` (`lastFullReconciliationAt`). A full-history pull runs when hydration is required, when the reconcile interval elapses (default 24h), or when the user clicks **Sync now** (always full). Idempotent ingest + `lastSeenCreatedAt` max guard prevent cursor regression on replay.

Vault rekey (`reconcileSyncVaultIdentity`): cursors copied to new `vaultId` with reset timestamps (same pattern as outbox rekey).

## E2E harness

`src/lib/nostr/sync/test/multi-device-harness.ts` with in-process `MockNostrRelay` (NIP-42 optional), isolated IndexedDB database name per device, shared relay URL.

Scenarios in `multi-device-sync.e2e.test.ts` cover:

- Cold-start convergence
- Bidirectional edits
- Divergent edits (archived branch count &gt; 0)
- Encrypted vault wire + at-rest
- Incremental cursor idempotency
- Partial relay failover
- NIP-42 auth relay
- Cursor persistence across storage reload

## UI

- `RelaySyncStatusPanel` in Nostr relay settings: phase, last synced, outbox pending, archived branch count, **Sync now** (calls `runClientRelaySyncNow`).
- Hidden when sync disabled or no relays (hosted / non-sync modes unchanged).

## PR 11 boundary

- Detect concurrent/divergent revisions via `summarizeSyncDivergence` (revisions not on applied head ancestry).
- Do **not** silently drop stored revisions; archived branches remain in `revisions` store for merge UI.

## Acceptance criteria

1. Two browsers with same signer + relays converge on note paths, bodies, `noteId`, applied heads, tombstones.
2. Cursors persist across reload; incremental pull does not miss overlap-window events.
3. Partial relay publish + multi-relay pull converges after recovery.
4. Encrypted vault: no plaintext on relay wire; unlock required for local publish path (PR 09 hook).
5. `CI=true bun test`, typecheck, lint, build pass.
6. Hosted Clerk/Railway paths unaffected when sync disabled.

## Security checklist

- [x] No plaintext paths/titles/bodies in Nostr tags or wire payloads
- [x] Inbound decrypt skip invalid events without aborting batch
- [x] Cursors contain no note content or keys
- [x] Divergence metadata exposes counts/ids only, not ciphertext
- [ ] Live strfry matrix (manual; see PR 09 docker notes)