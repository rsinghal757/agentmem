# Wave 3 — Final acceptance & roadmap honesty

**Status:** Implemented + Verified on branch `cursor/wave3-verification-cleanup-a3be` (PR targets `dev`)  
**Date:** 2026-12-12  
**Canonical 15-step scenario:** [`00-master-plan.md`](./00-master-plan.md) §8 “End-to-end MVP scenario” / checklist in [`09-product-requirements.md`](./09-product-requirements.md)

## Implemented

- Repeatable two-profile, multi-relay Playwright acceptance suite under `e2e/`
  - `bun run test:e2e:acceptance` (starts ≥2 local NIP-01 WebSocket relays, builds/starts Next with `ACCEPTANCE_E2E`, runs `e2e/acceptance/mvp-15-step.e2e.ts`, tears down process groups)
- Keyless / local-guest path hardening; acceptance mode uses dedicated `acceptance:` user ids (never Clerk `user_*`)
- Acceptance identity + MockLanguageModelV3 inference stub (`src/lib/acceptance/`)
- Production guards: acceptance mode hard-disabled when `RAILWAY_ENVIRONMENT` / `RAILWAY_PUBLIC_DOMAIN` / `VERCEL_ENV=production` / real `CLERK_SECRET_KEY` is present
- Sync lifecycle fix: manual Sync now always runs a fresh force-full cycle after in-flight kicks
- Sync UI: clear stale “Sync cycle completed.” before a new cycle (`data-testid="sync-cycle-status"`)
- Agent edit audit: await audit append on successful local mutations
- FNV-1a content hash (browser-safe; no `Bun.hash` in client ZIP import)
- `db:rollback:dev` exits cleanly after soft rollback (`requireJournalRemoval: true`)
- Hosted vault CAS: `EncryptionPolicyVaultStorage` delegates atomic `writeWithExpectedRevision` / `deleteWithExpectedRevision`
- BYOK base URL SSRF validation (https-only, no private/reserved hosts) at chat route + model factory
- Folder-deny path canonicalization shared with exclusions / vault paths (backslash / `..` bypass closed)
- Semantic retrieval: local hybrid BM25 + concept expansion offline; remote OpenAI-compatible embeddings when consented BYOK/embedding endpoint is configured (SSRF-validated), with graceful local fallback

## What the E2E suite stubs (honest)

| Surface | Stub / harness |
|---------|----------------|
| LLM | In-process `MockLanguageModelV3` via acceptance inference provider — no live OpenRouter/Chutes/OpenAI calls |
| Relays | Local in-process NIP-01 WebSocket relays (`e2e/harness/start-relays.ts`) — not public relays / NIP-42 |
| Auth | Keyless local mode + `x-acceptance-user-id: acceptance:…` header when `ACCEPTANCE_E2E=1` and `NEXT_PUBLIC_ACCEPTANCE_E2E=true` (Clerk skipped) |
| BYOK validate | Settings UI save/persist is exercised; provider probe may be mocked / not hit real Chutes |

## Semantic retrieval — live vs deferred

| Live today | Deferred |
|------------|----------|
| Offline hybrid: BM25 + local-dense concept lexicon / synonym expansion + RRF | In-browser local neural / WebGPU / WASM embedding model weights |
| Query-time remote embeddings when `embeddingBackend=remote-openai-compatible` + explicit consent + valid public https endpoint + network available | Always-on remote index writes without consent |
| Automatic fallback to local BM25 + local-dense when offline / unconfigured / remote fails | |

## Verified

| Gate | Result | Evidence |
|------|--------|----------|
| `bun install --frozen-lockfile` | Pass | local install log under `artifacts/` when captured |
| Fresh-DB migrations | Pass | `bun run db:migrate` |
| Non-destructive rollback + re-upgrade | Pass | `bun run db:rollback:dev` then `bun run db:migrate`; `bunx drizzle-kit check` |
| `bun run typecheck` | Pass | terminal output for this branch |
| `bun run lint` | Pass | terminal output for this branch |
| `CI=true bun test` | Pass | terminal output for this branch (includes new Wave 3 verification regressions) |
| `bun run build` | Pass | terminal output for this branch |
| 15-step two-profile multi-relay E2E | **15 / 15 PASS** | `artifacts/mvp-15-step-acceptance.log.md` + clean process teardown |

### 15-step E2E checklist

1. Open without mandatory hosted account — PASS  
2. Create local knowledge vault — PASS (`acceptance:` id)  
3. Import Obsidian notes — PASS  
4. Read/edit offline — PASS  
5. Search + knowledge graph — PASS  
6. Connect Nostr identity — PASS  
7. Configure relays (≥2) — PASS  
8. Synchronise to another device (ciphertext on wire) — PASS  
9. Resolve simultaneous offline edits (Keep both; both bodies preserved) — PASS  
10. Configure Chutes / BYOK in Settings UI (persist) — PASS  
11. Ask agent about selected knowledge (answer distinct from note text) — PASS  
12. Create/update atomic note via agent — PASS  
13. Inspect and reverse (undo) — PASS  
14. Export Markdown ZIP — PASS  
15. Continue with AI + network offline; read/edit still works — PASS  

## Outstanding

- Merge this PR into `dev`, then a deliberate `main` merge / release cut (not done here)
- Production deployment / live external relays / Clerk / Stripe smoke (out of scope; not run)
- Hosted Postgres “upgrade from production `main` dump” was **not** exercised; local additive rollback + re-upgrade and fresh migrate were
- Long-lived external relay / NIP-42 auth against public relays remains a follow-up ops concern
- In-browser neural embedding weights remain deferred (see table above)

## Bugs fixed in Wave 3 verification cleanup

1. Hosted save CAS bypassed via `EncryptionPolicyVaultStorage` wrapper → atomic CAS delegated  
2. BYOK `x-agentmem-byok-base-url` SSRF → strict public https validation + HTTP 400  
3. Folder-deny backslash / `..` bypass → shared canonical path normalizer  
4. `ACCEPTANCE_E2E` trusted in production-like hosts → hard-disable + `acceptance:` ids only  
5. Weak E2E assertions (conflict / agent answer / BYOK / offline) + orphan `next-server` teardown  
6. Roadmap doc referenced non-existent `/opt/cursor/artifacts/…` paths → removed; stubs documented  
7. Remote embeddings module unused → wired into semantic/hybrid search with local fallback  
8. `KeylessAccountScopeHost` leaked window listeners; BYOK wrap AAD unbound to userId; rollback default soft  
