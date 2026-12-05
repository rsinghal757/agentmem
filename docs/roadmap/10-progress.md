# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-05 (PR 09 merged with `dev` at `0a6984db`; migration `0010_user_nostr_relay_settings`, IDB v6 outbox)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **In progress** | PR 02 (#59); PR 03 on `dev` (#61) |
| 2 Local-first workspace | **In progress** | PR 04–06 on `dev`; PR 15 (#65) search index |
| 3 Nostr sync | **In progress** | PR 07 (#63); PR 08 (#68) on `dev`; PR 09 (#70) relay outbox |
| 4 Chutes inference | **In progress** | PR 12 (#62) |
| 5 Local agent | **In progress** | PR 13 (#67); PR 14 (#69) permissions on `dev` |
| 6 Product & migration | Not started | |

## Baseline (2026-12-05, `dev` + PR 09 branch)

| Command | Result |
|---------|--------|
| `bun run typecheck` | See PR #70 CI |
| `bun run lint` | See PR #70 CI |
| `CI=true bun test` | **681 pass**, 0 fail (155 files) |
| `bun run build` | See PR #70 CI |
| `bunx drizzle-kit check` | See PR #70 CI |

**Migrations on `dev` + PR 09:** `0008_user_agent_settings` (PR 14); `0009_user_vault_encryption_settings` (PR 08); **`0010_user_nostr_relay_settings` (PR 09)**. IndexedDB **v5** on `dev`; **v6** adds `sync_outbox` / `sync_published`.

## Open PRs

| PR | Branch | Title |
|----|--------|-------|
| #70 | `cursor/pr-09-relay-communication-outbox-e9e1` | 0xMem PR 09: Relay sync & outbox |

## Next actions

1. Merge PR 09 (#70) after CI green.
2. PR 10 — two-device sync harness.
3. Coordinate PR 15 (#65) with IDB v6.

## Research notes

| Item | Status |
|------|--------|
| Mock relay + NIP-42 (CI) | Verified in PR 09 |
| Relay publish encryption guards | Verified in PR 09 |
| Docker strfry | Documented in `09-relay-communication-outbox.md` |