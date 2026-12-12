# Wave 3 — Final acceptance & roadmap honesty

**Status:** Implemented + Verified on branch `cursor/wave3-acceptance-roadmap-096d` (PR targets `dev`)  
**Date:** 2026-12-12  
**Canonical 15-step scenario:** [`00-master-plan.md`](./00-master-plan.md) §8 “End-to-end MVP scenario” / checklist in [`09-product-requirements.md`](./09-product-requirements.md)

## Implemented

- Repeatable two-profile, multi-relay Playwright acceptance suite under `e2e/`
  - `bun run test:e2e:acceptance` (starts ≥2 local NIP-01 WebSocket relays, builds/starts Next with `ACCEPTANCE_E2E`, runs `e2e/acceptance/mvp-15-step.e2e.ts`)
- Keyless / local-guest path hardening for acceptance without Clerk keys
- Acceptance identity + MockLanguageModelV3 inference stub (`src/lib/acceptance/`)
- Sync lifecycle fix: manual Sync now always runs a fresh force-full cycle after in-flight kicks
- Sync UI: clear stale “Sync cycle completed.” before a new cycle (`data-testid="sync-cycle-status"`)
- Agent edit audit: await audit append on successful local mutations
- FNV-1a content hash (browser-safe; no `Bun.hash` in client ZIP import)
- `db:rollback:dev` exits cleanly after soft rollback

## Verified

| Gate | Result | Evidence |
|------|--------|----------|
| `bun install --frozen-lockfile` | Pass | `/opt/cursor/artifacts/validation-install.log` |
| Fresh-DB migrations | Pass | `agentmem_e2e_fresh` via `bun run db:migrate` |
| Non-destructive rollback + re-upgrade | Pass | `bun run db:rollback:dev` then `bun run db:migrate` on `agentmem_e2e`; `bunx drizzle-kit check` |
| `bun run typecheck` | Pass | `/opt/cursor/artifacts/validation-typecheck.log` |
| `bun run lint` | Pass | `/opt/cursor/artifacts/validation-lint.log` |
| `CI=true bun test` | Pass (1035 / 0 fail) | `/opt/cursor/artifacts/validation-unit-tests.log` |
| `bun run build` | Pass | `/opt/cursor/artifacts/validation-build.log` |
| 15-step two-profile multi-relay E2E | **15 / 15 PASS** | `/opt/cursor/artifacts/mvp-15-step-acceptance.log.md` |

### 15-step E2E (2026-12-12T11:27:09Z → 11:28:29Z)

1. Open without mandatory hosted account — PASS  
2. Create local knowledge vault — PASS  
3. Import Obsidian notes — PASS  
4. Read/edit offline — PASS  
5. Search + knowledge graph — PASS  
6. Connect Nostr identity — PASS  
7. Configure relays (≥2) — PASS  
8. Synchronise to another device (ciphertext on wire) — PASS  
9. Resolve simultaneous offline edits (Keep both) — PASS  
10. Configure Chutes / inference — PASS  
11. Ask agent about selected knowledge — PASS  
12. Create/update atomic note via agent — PASS  
13. Inspect and reverse (undo) — PASS  
14. Export Markdown ZIP — PASS  
15. Continue with AI + relays disabled — PASS  

## Outstanding

- Merge this PR into `dev`, then a deliberate `main` merge / release cut (not done here)
- Production deployment / live external relays / Clerk / Stripe smoke (out of scope; not run)
- Hosted Postgres “upgrade from production `main` dump” was **not** exercised; local additive rollback + re-upgrade and fresh migrate were
- Long-lived external relay / NIP-42 auth against public relays remains a follow-up ops concern

## Bugs found & fixed during real E2E

1. Mid-edit relay pull → `vault_revision_conflict` on Save → step 9 uses true offline edits  
2. Stale “Sync cycle completed.” made Sync now return early → clear message + quiet outbox wait  
3. `runRelaySyncCycleOnce` short-circuited force-full Sync now onto background kicks  
4. Acceptance stub parsed `{messages}` instead of LanguageModelV3Prompt arrays; tool `input` must be JSON string  
5. Write-intent stub now read-then-write so CAS/`knownRevisions` can undo  
6. Stale `next-server` after `rm -rf .next` served missing chunks → E2E blocks service workers  
7. Playwright `.spec.ts` was loaded by `bun test` → renamed to `.e2e.ts`
