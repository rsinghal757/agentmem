# Wave 3 — Final acceptance & roadmap honesty

**Status:** Implemented + Verified — Hardening Pass Items 1–8 + focused follow-up Items 1–5 on branch targeting `dev`  
**Date:** 2026-12-12  
**Canonical 15-step scenario:** [`00-master-plan.md`](./00-master-plan.md) §8 “End-to-end MVP scenario” / checklist in [`09-product-requirements.md`](./09-product-requirements.md)

## Implemented

- Repeatable two-profile, multi-relay Playwright acceptance suite under `e2e/`
  - `bun run test:e2e:acceptance` (starts ≥2 local NIP-01 WebSocket relays, builds/starts Next with `ACCEPTANCE_E2E`, runs `e2e/acceptance/mvp-15-step.e2e.ts`, tears down process groups)
- Extended production-hardening Playwright suite (Item 8)
  - `bun run test:e2e:hardening` → `e2e/scripts/run-hardening.ts` + `e2e/acceptance/production-hardening.e2e.ts`
  - Ordinary `next build` / `next start` **without** `ACCEPTANCE_E2E` and **without** Clerk keys
  - Real service workers (`serviceWorkers: "allow"`) + encrypted offline cold-start fail-closed / unlock
  - Process-group teardown with zero orphan listeners on the hardening port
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

## Hardening Pass (Items 1–8)

| Item | Scope | Where verified |
|------|--------|----------------|
| **1** | Encrypted offline cold-start fail-closed binding | Unit: `offline-encryption-binding.test.ts`; E2E: `test:e2e:hardening` steps 6–7 |
| **2** | Consent-based encrypted guest adoption + full destination rollback (wrap + encryption-on flag) + consent-gate clear without stale guest re-bind | Unit: `encrypted-guest-adoption.test.ts`, `account-scope-host-sync.test.ts` |
| **3** | Durable local chats across logout / account switch | Unit: `durable-chat-account-lifecycle.test.ts`; E2E hardening step 8 (app-written chat via AgentDock → real `agentmem-chat` IndexedDB, survives reload + lock, account-scoped) |
| **4** | Atomic note + revision reads | Unit: `atomic-note-snapshot.test.ts` |
| **5** | Accountless production (no Clerk 500s) + guest BYOK/settings with **explicit** consent (no auto-mint, no swallow of `CONSENT_REQUIRED`) | Unit: `accountless-production.test.ts`, `byok-local-consent.test.ts`, `InferenceSettingsPanel.test.tsx`, `resolve.test.ts`; E2E hardening steps 1, 3, 4 |
| **6** | Relay sync never false-complete under silent/hard REQ caps (real `queryEventsPage` + local WebSocket) | Unit/E2E-style: `relay-revision-query.test.ts`, `relay-revision-query-hard-cap.e2e.test.ts`, `relay-sync-completeness.test.ts` |
| **7** | Hosted V2 encryption dual-CAS atomicity (missing note rolls back revision write) | Unit: `hosted-v2-encryption-atomicity.test.ts`, `cas-routes.test.ts` |
| **8** | Ordinary production build + real SW + encrypted offline cold-start E2E | `bun run test:e2e:hardening` (9/9) + re-verify `bun run test:e2e:acceptance` (15/15); both suites also run in GitHub Actions CI |

### What Item 8 genuinely exercises

- Ordinary production bake: `NEXT_PUBLIC_ENABLE_LOCAL_VAULT=true`, **no** `ACCEPTANCE_E2E` / `NEXT_PUBLIC_ACCEPTANCE_E2E`, **no** Clerk publishable/secret keys → guest ids are `local-guest:…`
- Real service worker registration & activation (`navigator.serviceWorker.ready` / active `sw.js`)
- Guest agent folder permissions + note exclusions persist without Clerk
- BYOK save **with explicit consent checkbox** + Validate click asserting the real validation result/status (not the idle “Validate key” button label); zero app HTTP 500s (live provider probe may fail closed in UI without real keys)
- Local vault encryption enable → encrypted note write → **raw `agentmem-vault` IndexedDB inspect** asserts `0xmem:enc:v1:` envelope and **no plaintext** at rest → lock / offline SW cold-start reload → plaintext **not** exposed → unlock offline → read/edit → reload still fail-closed
- Step 8: **app-written** durable local chat via AgentDock “New conversation” (not a synthetic IDB put) → raw `agentmem-chat` / `chat_threads` inspect under `${local-guest:…}\0local` → survives reload + vault-session lock; absent under a forged foreign scope
- Step 9: create-only collision in the real browser — UI offers **Open existing note** / **Choose another name**; raw vault IDB content is byte-identical (not overwritten)
- Clean process-group teardown (no orphan listeners on the hardening port)
- GitHub Actions: `e2e-hardening` + `e2e-acceptance` jobs run in parallel with `quality` on PRs and pushes to `dev`/`main` (Playwright Chromium; no Clerk secrets required)

### Accountless `local-guest:` header trust boundary

In accountless mode (no Clerk keys), any anonymous client can supply an `x-agentmem-local-user-id: local-guest:…` header. That id is **not** a cryptographic identity — it is a client-claimed storage partition key.

Operators of **public** accountless deployments should:

- Prefer **BYOK-only** inference (no shared operator provider keys), and/or
- Apply request rate limits / abuse controls if operator-hosted inference keys are configured

Explicit BYOK provider consent is still required before note/chat context may leave the device; the server never auto-mints consent for local/accountless BYOK.

### Hardening commands

```bash
bun run typecheck
bun run lint
CI=true bun test
bunx drizzle-kit check
# generate must report no schema drift (do not commit empty migrations)
bunx drizzle-kit generate
bun run build
bun run test:e2e:acceptance   # 15/15 + clean teardown
bun run test:e2e:hardening    # 9/9 + clean teardown
```

### GitHub Actions CI (browser suites)

`.github/workflows/ci.yml` runs three jobs in parallel on pull requests and pushes to `dev`/`main`:

| Job | Command | Notes |
|-----|---------|-------|
| `quality` | typecheck / lint / unit tests / drizzle / build | Postgres service `agentmem_ci` |
| `e2e-hardening` | `bunx playwright install --with-deps chromium` then `bun run test:e2e:hardening` | Ordinary production bake; **no** Clerk / acceptance secrets; timeout 20m |
| `e2e-acceptance` | `bunx playwright install --with-deps chromium` then `bun run test:e2e:acceptance` | Acceptance stubs only; **no** Clerk keys; timeout 20m |

## What the E2E suites stub (honest)

| Surface | 15-step acceptance | Hardening Item 8 |
|---------|--------------------|------------------|
| LLM | In-process `MockLanguageModelV3` via acceptance inference | Not exercised (no agent turn) |
| Relays | Local in-process NIP-01 WebSocket relays | Not started |
| Auth | `ACCEPTANCE_E2E` + `acceptance:…` headers (Clerk skipped) | Ordinary accountless guest (`local-guest:…`); Clerk keys absent |
| Service workers | **Blocked** (`serviceWorkers: "block"`) | **Allowed** (real SW register/activate + offline shell) |
| BYOK validate | Settings save/persist; probe may be mocked | Save with explicit consent + Validate UI result message; probe hits network and may error without live keys |
| Encryption / SW cold-start | Not covered | Covered end-to-end |
| Durable chats | Not covered | Step 8: app UI → real `agentmem-chat` IDB persistence across reload + scope isolation |
| Raw vault IDB ciphertext | Not covered | Step 5: `page.evaluate` on `agentmem-vault` / `notes` asserts envelope, no plaintext |
| Create-only collision UI | Not covered | Step 9: Open existing / Choose another name + raw IDB non-overwrite |

## Semantic retrieval — live vs deferred

| Live today | Deferred |
|------------|----------|
| Offline hybrid: BM25 + local-dense concept lexicon / synonym expansion + RRF | In-browser local neural / WebGPU / WASM embedding model weights |
| Query-time remote embeddings when `embeddingBackend=remote-openai-compatible` + explicit consent + valid public https endpoint + network available | Always-on remote index writes without consent |
| Automatic fallback to local BM25 + local-dense when offline / unconfigured / remote fails | |

## Verified

| Gate | Result | Evidence |
|------|--------|----------|
| `bun install --frozen-lockfile` | Pass | local install |
| Fresh-DB migrations | Pass | `bun run db:migrate` |
| Non-destructive rollback + re-upgrade | Pass | `bun run db:rollback:dev` then `bun run db:migrate`; `bunx drizzle-kit check` |
| `bun run typecheck` | Pass | terminal output for this branch |
| `bun run lint` | Pass | terminal output for this branch |
| `CI=true bun test` | Pass | terminal output for this branch |
| `bunx drizzle-kit check` / `generate` | Pass / no schema drift | terminal output for this branch |
| `bun run build` | Pass | terminal output for this branch |
| 15-step two-profile multi-relay E2E | **15 / 15 PASS** | `artifacts/mvp-15-step-acceptance.log.md` + clean process teardown |
| Production + real SW + encrypted offline cold-start + raw IDB | **9 / 9 PASS** | `artifacts/production-hardening-acceptance.log.md` + clean process teardown |
| GitHub Actions `e2e-hardening` + `e2e-acceptance` | Wired | `.github/workflows/ci.yml` parallel jobs (no Clerk secrets) |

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

### Hardening Item 8 checklist

1. Ordinary production load + local vault (no `ACCEPTANCE_E2E`, no Clerk) — PASS  
2. Real service worker registers and activates — PASS  
3. Guest settings: agent folder permissions + exclusions (zero 500s) — PASS  
4. BYOK configuration with explicit consent + validate result message (zero HTTP 500s) — PASS  
5. Enable local vault encryption + save encrypted note + **raw IDB ciphertext envelope** — PASS  
6. Encrypted offline cold-start fail-closed before unlock — PASS  
7. Unlock offline and read/edit encrypted note — PASS  
8. App-written durable local chat in real IndexedDB across reload + runtime secret teardown + account-scope isolation (keyless; no Clerk multi-account UI) — PASS  
9. Create-only collision UI (**Open existing note** / **Choose another name**) + raw IDB non-overwrite — PASS  

## Final correctness pass — Task 3 (hosted V1→V2 production lifecycle)

| Status | Detail |
|--------|--------|
| **Implemented (merged to `dev` via #106)** — not independently verified | Wire `upgradeV1EnvelopesToV2` into the authenticated unlocked vault lifecycle: `runUpgradeV1EnvelopesToV2AtRest` + `resumeV1V2MigrationIfNeeded` / `V1V2MigrationLifecycleHost` auto-detect leftover V1 heads+revisions (local + hosted CAS), resume after unlock/reload, CAS guards against clobbering newer revisions, account/lock/epoch/rotation skips, client-side crypto only, recoverable runtime progress/error (never marks `complete` while V1 or integrity errors remain; schema flip deferred when hosted policy unconfirmed). Settings shows status + manual resume. Lifecycle acceptance: `v1-v2-migration-lifecycle.test.ts` (interrupt → destroy session → unlock → auto-resume → readable V2 bindings). |
| **Outstanding** | Independent verification of the production hosted V1→V2 lifecycle; browser E2E against live hosted Postgres ciphertext; no claim of independently verified production cutover. Task 1 (guest adoption) is merged to `dev` via #105 and is **not independently verified**. Task 2 (relay completeness) is implemented in #107 and is **not independently verified**. |

## Outstanding / remaining limitations (honest)

- **No `main` merge** and **no production deployment** from this hardening pass
- **No live Clerk / Stripe / public-relay** smoke
- Hosted Postgres “upgrade from production `main` dump” was **not** exercised
- Long-lived external relay / NIP-42 auth against public relays remains a follow-up ops concern
- In-browser neural / WebGPU embedding model weights remain deferred (see table above)
- Hardening BYOK “Validate key” may fail against the real provider without live credentials; the gate asserts **no app HTTP 500s** and a handled UI validation **result** (not the button label)
- Keyless hardening step 8 does **not** exercise a Clerk account A→B switch UI (that UI is absent without Clerk); it proves app-written IndexedDB durability + scope isolation across reload/lock instead. Multi-account switch durability remains covered by unit tests in `durable-chat-account-lifecycle.test.ts`
- Hardening step 8 does not Send a chat turn (vault locked after offline cold-start refuses plaintext chat writes; no LLM stub); it proves the app-created `chat_threads` row via AgentDock “New conversation”
- **NIP-01 completeness (outstanding constraint, not a missing feature):** timestamp+`limit` pagination cannot cryptographically prove relay exhaustion under silent REQ caps; see [`nip01-timestamp-pagination-completeness.md`](./nip01-timestamp-pagination-completeness.md). NIP-11 `max_limit` remains an advertisement, not a guarantee.
- **Task 1:** implemented and merged to `dev` (#105) — **not independently verified**
- **Task 2:** implemented in #107 — **not independently verified**
- **Task 3:** implemented and merged to `dev` (#106) — **not independently verified**

## Final correctness pass — Task 2 (PR #107, targeting `dev` only)

| Task | Status | What | Notes |
|------|--------|------|-------|
| **P1 prevent false relay completeness** | **Implemented in #107** (**not** independently verified) | Never certify `verified_complete` when same-timestamp silent caps of 1 / below-pageSize / pageSize(=200) remain unproven; empty-below-boundary must not prove exhaustion; soft `unverified_ambiguous` keeps watermarks frozen, data usable, reconciliation eligible; sync status surfaces ambiguity | Primary: `relay-revision-query.ts`; docs: `nip01-timestamp-pagination-completeness.md`; regressions: `relay-silent-cap-ambiguity.test.ts`, `relay-revision-query-hard-cap.e2e.test.ts`, `RelaySyncStatusPanel.test.tsx` |

## Bugs fixed in Wave 3 verification cleanup

1. Hosted save CAS bypassed via `EncryptionPolicyVaultStorage` wrapper → atomic CAS delegated  
2. BYOK `x-agentmem-byok-base-url` SSRF → strict public https validation + HTTP 400  
3. Folder-deny backslash / `..` bypass → shared canonical path normalizer  
4. `ACCEPTANCE_E2E` trusted in production-like hosts → hard-disable + `acceptance:` ids only  
5. Weak E2E assertions (conflict / agent answer / BYOK / offline) + orphan `next-server` teardown  
6. Roadmap doc referenced non-existent `/opt/cursor/artifacts/…` paths → removed; stubs documented  
7. Remote embeddings module unused → wired into semantic/hybrid search with local fallback  
8. `KeylessAccountScopeHost` leaked window listeners; BYOK wrap AAD unbound to userId; rollback default soft  

## Focused hardening follow-up Items 1–5 (PRs #101, #102, this PR)

| Item | PR | What landed | Verification |
|------|-----|-------------|--------------|
| **1** | [#101](https://github.com/rsinghal757/agentmem/pull/101) | Guest→destination encryption adoption matrix (all 4 plaintext/encrypted combos); raw IDB ciphertext/AAD verify before finalize; full wrap + encryption-on rollback | Unit: `encrypted-guest-adoption-matrix.test.ts` |
| **2** | [#101](https://github.com/rsinghal757/agentmem/pull/101) | Atomic create-only note creation (IndexedDB txn, Postgres conditional insert, API `createOnly` → 409 `NOTE_ALREADY_EXISTS`, UI Open existing / Choose another name) | Unit: `create-only-atomicity.test.ts`, `route.put.test.ts`; **browser:** hardening step 9 (raw IDB non-overwrite) |
| **3** | [#102](https://github.com/rsinghal757/agentmem/pull/102) | NIP-11 silent/hard REQ-cap completeness (`verified_complete` / `unverified_ambiguous` / `incomplete_capped`); never false-completes | Unit: `relay-nip11.test.ts`, `relay-silent-cap-ambiguity.test.ts` |
| **4** | [#102](https://github.com/rsinghal757/agentmem/pull/102) | Hosted V1→V2 reseal recovery (idempotent/resumable; asymmetric tip heal; local dual-CAS) | Unit: `hosted-v1-v2-reseal-recovery.test.ts` |
| **5** | this PR | Raw IndexedDB inspection of **app-written** records in Playwright + wire both browser suites into GitHub Actions | Hardening steps 5/8/9; CI jobs `e2e-hardening` + `e2e-acceptance` |

### Item 5 raw IndexedDB checks (Playwright `page.evaluate`)

1. **Encrypted vault (`agentmem-vault` / `notes`)** — after UI save of an encrypted note, stored `content` starts with `0xmem:enc:v1:` and does **not** contain the plaintext body  
2. **Durable local chats (`agentmem-chat` / `chat_threads`)** — thread created through AgentDock “New conversation” (not a test-seeded store); survives reload + vault lock; present under `${local-guest:…}\0local` and absent under a forged foreign scope  
3. **Create-only collision** — colliding create offers **Open existing note** / **Choose another name**; raw vault note bytes unchanged after collision  

### Earlier audit follow-up fixes (pre-#101)

1. Real relay `queryEventsPage` + drain logic detects silent/hard REQ caps (NOTICE + same-timestamp heuristics); never false-completes Scenarios A/B  
2. BYOK consent: no pre-tick on settings failure; no swallow of `CONSENT_REQUIRED`; no server-side auto-mint in local/accountless `resolve.ts`  
3. Encrypted guest adoption rollback restores destination wrap + encryption-on flag  
4. Consent gate clear commits clerk remembered id before clear so subscribers do not re-bind the stale guest  
5. Dual CAS missing-note path aborts the transaction (revision write rolled back)  
6. Hardening E2E step 4/8 + roadmap honesty (including `local-guest:` trust boundary)

## Final correctness pass (Dec 17 review) — Task 1

| Task | Status | What | Verification |
|------|--------|------|--------------|
| **1** | **Implemented (merged to `dev` via [#105](https://github.com/rsinghal757/agentmem/pull/105))** — not independently verified | P0 concurrency-safe guest adoption: atomic `writeCreateOnly` imports for **all four** encryption combinations including plaintext→plaintext (`adoptLocalGuestVaultOnSignIn`); encrypted-path identity/revision/raw-content tracking + CAS rollback; incremental seal rollback records; retain wrap + enable encryption when surviving ciphertext depends on the installed key; surface `rollback_conflict`; preserve guest source | Unit: `encrypted-guest-adoption-concurrency.test.ts` (6 races); `local-guest-adoption-concurrency.test.ts` (plaintext TOCTOU fails on `fbdf621`); matrix + consent + onboarding suites still green |
| **2** | **Implemented in #107** — not independently verified | P1 prevent false relay completeness under silent REQ caps | See Task 2 section above |
| **3** | **Implemented (merged to `dev` via #106)** — not independently verified | Hosted V1→V2 production lifecycle | See Task 3 section above |
