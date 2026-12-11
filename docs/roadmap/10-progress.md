# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-11 (PR 11 #73 merged; PR 16 onboarding & MVP polish on branch)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **Done** | PR 02–03 on `dev` |
| 2 Local-first workspace | **Done** | PR 04–06, PR 15 search index |
| 3 Nostr sync | **Done** | PR 07–11 merged to `dev` |
| 4 Chutes inference | **Done** | PR 12 on `dev` |
| 5 Local agent | **Done** | PR 13–14, PR 15 retrieval |
| 6 Product & migration | **Done** | PR 16 — onboarding, migration wizard, settings UX |

**All 16 / 16 roadmap PRs implemented on `dev` after PR 16 merge.**

## Baseline (2026-12-11, PR 16 branch)

| Command | Result |
|---------|--------|
| `bun run typecheck` | See PR 16 CI |
| `bun run lint` | See PR 16 CI |
| `CI=true bun test` | See PR 16 CI |
| `bun run build` | See PR 16 CI |
| `bunx drizzle-kit check` | See PR 16 CI |

**Migrations on `dev`:** through `0010_user_nostr_relay_settings`. IndexedDB **v9** (`sync_cursors`).

## Merged PRs (recent)

| PR | Branch | Title |
|----|--------|-------|
| #73 | `dev` | 0xMem PR 11: Conflict resolution & recovery |
| #72 | `dev` | 0xMem PR 10: Multi-device synchronisation |
| (pending) | `cursor/pr-16-onboarding-migration-mvp-a134` | 0xMem PR 16: Onboarding, migration & MVP polish |

## PR 16 — onboarding & MVP polish (2026-12-11)

- First-run `OnboardingHost` + `onboarding-state` persistence (skip, complete, reopen from Settings).
- Unified `SettingsNav`; `/settings/portability` with `PortabilityMigrationPanel` + `HostedToLocalMigrationWizard`.
- `WorkspaceStatusChips` (local-first, vault lock, sync, conflicts).
- Doc: `16-onboarding-migration-mvp.md`.

## PR 11 — conflict resolution & recovery (2026-12-11, merged #73)

- Merge revisions (`operation: merge`); `ConflictResolutionPanel`, `VaultRecoveryPanel`.
- Doc: `11-conflict-resolution-and-recovery.md`.

## Next actions

1. Review/merge PR 16 after CI green.
2. Human approval for any production cutovers per master plan §9 (not required for PR 16 code).

## Research notes

| Item | Status |
|------|--------|
| Mock relay + NIP-42 (CI) | Verified in PR 09 |
| Hosted→local migration non-destructive | Verified in PR 16 tests |