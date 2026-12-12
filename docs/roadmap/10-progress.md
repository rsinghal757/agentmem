# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-12 (Wave 3 final acceptance & roadmap honesty)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md).

**Wave 3 acceptance:** [`17-wave3-acceptance-and-roadmap.md`](./17-wave3-acceptance-and-roadmap.md).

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
| Wave 1–3 P0/P1/P2 + verification | **Done on `dev`** | Through `1ac4bb5` |
| Wave 3 final acceptance E2E | **Verified** | 15/15 two-profile multi-relay |

## Honesty legend

| Label | Meaning |
|-------|---------|
| **Implemented** | Code landed on `dev` (or this acceptance PR) |
| **Verified** | Exercised by named automated suites / the 15-step E2E |
| **Outstanding** | Not claimed — e.g. `main` cut, production deploy, live Clerk/Stripe/public relays |

## Baseline (2026-12-12, Wave 3 acceptance branch)

| Command | Result |
|---------|--------|
| `bun install --frozen-lockfile` | Pass |
| Fresh-DB + rollback/re-upgrade migrations | Pass (local Postgres) |
| `bun run typecheck` | Pass |
| `bun run lint` | Pass |
| `CI=true bun test` | Pass — 1035 tests |
| `bun run build` | Pass |
| `bun run test:e2e:acceptance` | Pass — **15 / 15** steps |

**Migrations on `dev`:** through `0011_note_id_default` (additive chain). IndexedDB sync cursors + agent audit v2.

## Wave 3 acceptance PR (this branch)

- Doc: `17-wave3-acceptance-and-roadmap.md`
- Suite: `e2e/acceptance/mvp-15-step.e2e.ts` via `bun run test:e2e:acceptance`
- Product checklist in `09-product-requirements.md` marked verified against that E2E

## Next actions (Outstanding)

1. Merge acceptance PR → `dev`
2. Deliberate `main` merge / release cut (human)
3. Production / live-relay / Clerk / Stripe smoke (ops; not run in this PR)

## Research notes

| Item | Status |
|------|--------|
| Mock relay + NIP-42 (CI) | Verified in PR 09 |
| Hosted→local migration non-destructive | Verified in PR 16 tests |
| Two-profile multi-relay MVP E2E | **Verified** Wave 3 acceptance |