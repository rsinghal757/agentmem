# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-11 (PR 10 #72 merged to `dev`; PR 11 conflict resolution on branch)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **In progress** | PR 02 (#59); PR 03 on `dev` (#61) |
| 2 Local-first workspace | **In progress** | PR 04–06 on `dev`; PR 15 (#65) search index |
| 3 Nostr sync | **In progress** | PR 07 (#63); PR 08 (#68); PR 09 (#70); PR 10 (#72) merged; PR 11 on branch |
| 4 Chutes inference | **In progress** | PR 12 (#62) |
| 5 Local agent | **In progress** | PR 13 (#67); PR 14 (#69) permissions on `dev` |
| 6 Product & migration | Not started | |

## Baseline (2026-12-11, PR 11 branch)

| Command | Result |
|---------|--------|
| `bun run typecheck` | See PR 11 CI |
| `bun run lint` | See PR 11 CI |
| `CI=true bun test` | See PR 11 CI |
| `bun run build` | See PR 11 CI |
| `bunx drizzle-kit check` | See PR 11 CI |

**Migrations on `dev`:** `0010_user_nostr_relay_settings` (PR 09). IndexedDB **v9** adds **`sync_cursors`** (per-relay checkpoints); **v8** `note_heads`; **v7** per-relay publish ledger; **v6** outbox.

## Open PRs

| PR | Branch | Title |
|----|--------|-------|
| #72 merged | `dev` | 0xMem PR 10: Multi-device synchronisation |
| (pending) | `cursor/pr-11-conflict-resolution-d72f` | 0xMem PR 11: Conflict resolution & recovery |

## PR 09 — Codex follow-ups (2026-12-05)

- Encrypt inbound tombstones/orphans in `EncryptedVaultStorage` before IDB persist.
- Ancestor outbox backfill (parent-first, idempotent) when sync becomes eligible.
- Inbox ingest: resolve by `noteId`, move source removal, batch topological multi-pass, delete duplicate guard.
- `RelaySyncLifecycleHost` in workspace shells (not settings-only).
- IDB sync move: search-index removal after notes/revisions transaction commits.
- Tombstone heads kept for parent match (remote restore after delete).
- Relay pull: vault-tag prefilter + per-event decrypt skip (no batch abort).
- Inbox batch: head advancement-only progress, duplicate skips re-archive, bounded passes.
- Inbound path collisions archive to orphans (encrypted at rest); `applySyncedRevision` guards on IDB/memory.
- Outbox retry / lifecycle flush re-read sync settings + relays at fire time via `relay-sync-context`.

### Codex round 13 (restore parentage uses applied tombstone)

- Restore paths pass retained applied heads (including delete tombstones) into `resolveParentHeadForRestore`; destination path still uses `restoreDestinationPath` (historical path when head is tombstone). IndexedDB, memory, Postgres, encryption-policy aligned.
- Regression: orphaned concurrent remote update does not become restore parent; peer tombstone ingests restore (`restore-tombstone-orphan-parent.test.ts`).

### Codex round 12 (retained-path restore guard + v8 upgrade sequencing)

- `releaseRetainedHeadAwayFromPath` deletes a materialized path row only when the occupant’s `noteId` matches the retained note; avoids evicting unrelated live notes (and their search rows) on restore — IndexedDB + memory.
- v1/v2→v8: `note_heads` backfill runs after legacy identity backfill completes; identity backfill also writes heads inline when minting ids. Upgrade tests assert defined `noteId` on every head row.

### Codex round 11 (IDB v8 applied heads by note id)

- IndexedDB **`note_heads`** store: tombstones and live heads keyed by `(userId, noteId)` so reusing a path does not overwrite another note’s applied head; `getNoteHeadById` / sync apply CAS read from `note_heads`; v7→v8 backfill.
- Regression: same-path A/B create/delete relay batch converges without re-applying heads; replay is duplicate-only (`indexeddb-same-path-relay-ingest.test.ts`).

### Codex round 10 (relay REQ auth, ingest ancestry cache)

- Relay pool: `automaticallyAuth` + `onauth` on `querySync` so protected relays authenticate reads (NIP-42); mock relay sends `auth-required` on unauthenticated REQ.
- Inbox batch: per-note ancestry cache — one `listRevisions` per note per batch; head advances on apply.

### Codex round 9 (inbound encrypt barrier, restore tombstone)

- `EncryptedVaultStorage.applySyncedRevision` / `storeOrphanRevision` run seal + persist inside `withEncryptWriteLifecycle` (rotation-cancel safe).
- IndexedDB/memory restore + inbound apply call `releaseRetainedHeadAwayFromPath` before live head write (move → delete → restore at historical path).

### Codex round 7 (applied heads + wire vault id)

- `getNoteHeadById` / sync apply CAS use **materialized** heads only; tombstones kept as `deleted` rows; ingest re-applies orphans when parents land; ancestry-aware duplicate skips re-archiving.
- Nostr wire `vaultId` stays **signer-derived** when encryption is enabled; legacy offline id → signer rekey clears published ledger and resets outbox relay acks.

### Codex round 6 (sync CAS + tombstone backfill)

- `applySyncedRevision` revalidates parent chain inside the read/write transaction; conflicts archive revision only (encrypted sealing before tx).
- Relay ancestor backfill discovers note ids from revision-only history (deleted tombstones without live heads).

### Codex round 5 (IDB v7, signer vault id)

- IDB sync move / restore: validate before mutations; `abortIdbTransaction` on path/restore conflicts.
- Publication ledger is **per (revision, relay URL)**; backfill + flush target only relays missing acks; relay list changes reopen published rows for new relays.
- Default sync **vault id** derived from signer pubkey (SHA-256 domain); one-time outbox rekey from legacy offline id; inbound filter uses derived id; no sync without signer.
- Regression: move abort, relay A→B backfill, two-browser signer convergence (+ encrypted rekey).

## PR 10 — multi-device sync (2026-12-11)

- `runRelaySyncCycle`: outbox flush, per-relay cursor pull, divergence summary, runtime snapshot.
- IDB **v9** `sync_cursors`; overlap `since`; vault rekey resets cursors.
- **Full reconciliation:** `vault_reconcile_meta` + 24h periodic full pull; **Sync now** always full-history.
- `relay-sync-lifecycle`: Web Lock cycle, online + visibility + interval; manual sync API.
- UI: `RelaySyncStatusPanel` (controlled settings props + `subscribeLocalRelaySettings`).
- E2E: `multi-device-harness.ts` + `multi-device-sync.e2e.test.ts` (overlap recovery tests).
- Doc: `10-multi-device-sync.md`.
- Codex follow-up: delayed offline publish recovery + settings panel reactivity (#72).

## PR 11 — conflict resolution & recovery (2026-12-11)

- Merge revisions (`operation: merge`) with dual parents; multi-parent ancestry in `summarizeSyncDivergence`.
- `commitMergeResolution` on IDB/memory storage; relay outbox + encryption decorators.
- `ConflictResolutionPanel`, `VaultRecoveryPanel`; note header + relay status integration.
- E2E: branch resolutions + path collision keep-both; recovery cursor/outbox helpers.
- Doc: `11-conflict-resolution-and-recovery.md`.

## Next actions

1. Review/merge PR 11 after CI green.
2. Coordinate PR 15 (#65) with IDB v6.

## Research notes

| Item | Status |
|------|--------|
| Mock relay + NIP-42 (CI) | Verified in PR 09 |
| Relay publish encryption guards | Verified in PR 09 |
| Docker strfry | Documented in `09-relay-communication-outbox.md` |