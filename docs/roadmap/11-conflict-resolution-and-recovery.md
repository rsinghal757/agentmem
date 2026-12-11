# 0xMem PR 11 — Conflict resolution & recovery

**Status:** Implemented (`cursor/pr-11-conflict-resolution-d72f`)  
**Depends on:** PR 06 stable note IDs (#), PR 10 multi-device sync (#72)  
**ADR:** [008-revision-and-conflict-resolution](../adr/008-revision-and-conflict-resolution.md), [006-encryption-and-key-recovery](../adr/006-encryption-and-key-recovery.md)

## Objective

Deterministic conflict detection and resolution on the revision DAG, user-facing merge UI, and safe vault/sync recovery flows without leaking ciphertext or keys.

## Merge revision model

- New `merge` revision operation with **two parent revision IDs** (sorted lexicographically for stability).
- Resolution always **materializes** the applied head (`note_heads` + live note row) and updates search index + relay outbox (when sync enabled).
- `summarizeSyncDivergence` treats a branch as resolved when its revision id lies in the **multi-parent** ancestry of the applied head.

### Resolution actions

| Action | Effect |
|--------|--------|
| Keep local | Merge revision keeps current head markdown/path; both parents recorded |
| Accept remote | Merge adopts branch tip markdown/path (with path occupancy checks) |
| Manual merge | User-supplied markdown in merge revision |
| Keep both | Fork branch markdown to `note (hosted copy).md` (reuse PR 04 path allocator) + merge on original note |

Path-collision orphans (distinct `noteId` at same path) support **Keep both** (fork orphan) and **Accept remote** (move local aside, promote orphan).

## UI

- `ConflictResolutionPanel` — side-by-side preview, actions, encrypted/locked graceful messaging
- Surfaced from `NoteDocument` header (per-note filter), `RelaySyncStatusPanel` when archived branches &gt; 0
- `VaultRecoveryPanel` in Settings — Markdown ZIP export, relay re-hydration (cursor reset + full sync), failed outbox retry

## Recovery

- `resetRelayHydrationCursors` clears `hydrated` / overlap without deleting local notes or outbox rows
- `retryFailedOutboxEntries` requeues failed rows as `pending`
- Passphrase/key recovery remains client-only (Vault encryption settings); no server key material

## Acceptance criteria

1. Two-device offline edit → sync → conflict → each resolution mode → merge sync → `archivedBranchCount === 0` on both devices
2. Path collision keep-both preserves two distinct notes without silent overwrite
3. Encrypted conflicts decrypt for compare when unlocked; locked UI does not dump envelopes
4. Relay re-hydration converges without dropping unsynced outbox items
5. `CI=true bun test`, typecheck, lint, build pass

## Security checklist

- [x] No plaintext paths/titles/bodies in Nostr tags or wire payloads
- [x] Merge revisions encrypted at rest when vault encryption enabled
- [x] Recovery export runs locally; diagnostics contain no key material
- [x] Divergence metadata exposes counts/paths only in UI, not on relay