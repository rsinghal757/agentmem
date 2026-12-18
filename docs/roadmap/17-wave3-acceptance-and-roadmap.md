# Wave 3 — Final acceptance & roadmap honesty

**Date:** 2026-12-17  
**Canonical 15-step scenario:** [`00-master-plan.md`](./00-master-plan.md) §8 “End-to-end MVP scenario” / checklist in [`09-product-requirements.md`](./09-product-requirements.md)

## Status (as of `dev` @ `9645401`)

All rows below are **Implemented (merged to `dev`) — not independently verified**. Independent verification is a separate reviewer pass later. No production deploy and no `main` merge from this wave.

| Work item | Status | PR(s) / commit | Regression / evidence |
|-----------|--------|----------------|------------------------|
| 15-step two-profile multi-relay acceptance E2E + honest roadmap | **Implemented (merged to `dev`) — not independently verified** | [#94](https://github.com/rsinghal757/agentmem/pull/94) `a1d0abc` | `bun run test:e2e:acceptance` → `e2e/acceptance/mvp-15-step.e2e.ts`; `artifacts/mvp-15-step-acceptance.log.md` |
| Wave 3 verification cleanup (CAS, SSRF, path deny, acceptance guards) | **Implemented (merged to `dev`) — not independently verified** | [#95](https://github.com/rsinghal757/agentmem/pull/95) `cd71b5a` | Hosted CAS via `EncryptionPolicyVaultStorage`; BYOK SSRF; folder-deny canonicalization; acceptance production hard-disable |
| Hardening Items 1–3 (offline bind, guest adoption, durable chats) | **Implemented (merged to `dev`) — not independently verified** | [#96](https://github.com/rsinghal757/agentmem/pull/96) `6eb0450` | `offline-encryption-binding.test.ts`, `encrypted-guest-adoption.test.ts`, `durable-chat-account-lifecycle.test.ts` |
| Hardening Items 4–7 (atomic reads, accountless prod, relay caps, V2 enc CAS) | **Implemented (merged to `dev`) — not independently verified** | [#97](https://github.com/rsinghal757/agentmem/pull/97) `d8d6e4c` | `atomic-note-snapshot.test.ts`, `accountless-production.test.ts`, `relay-sync-completeness.test.ts`, `hosted-v2-encryption-atomicity.test.ts` |
| Hardening Item 8 (ordinary prod build + real SW + encrypted offline E2E) | **Implemented (merged to `dev`) — not independently verified** | [#98](https://github.com/rsinghal757/agentmem/pull/98) `0c287b3` | `bun run test:e2e:hardening` → `production-hardening.e2e.ts` (9/9) |
| Hardening audit follow-up (relay caps, BYOK consent, adoption/CAS/E2E) | **Implemented (merged to `dev`) — not independently verified** | [#99](https://github.com/rsinghal757/agentmem/pull/99) `2cdcc3d` | `relay-revision-query-hard-cap.e2e.test.ts`; BYOK consent; adoption rollback wrap restore |
| Relay hard-cap / account-scope race cleanup | **Implemented (merged to `dev`) — not independently verified** | [#100](https://github.com/rsinghal757/agentmem/pull/100) `55641fe` | Uncapped same-second completeness; cancelled sync scope guard |
| Focused follow-up Items 1–2 (adoption encryption matrix + atomic create-only) | **Implemented (merged to `dev`) — not independently verified** | [#101](https://github.com/rsinghal757/agentmem/pull/101) `8022232` | `encrypted-guest-adoption-matrix.test.ts`, `create-only-atomicity.test.ts`, `route.put.test.ts`; hardening step 9 |
| Focused follow-up Items 3–4 (NIP-11 completeness + V1→V2 reseal recovery) | **Implemented (merged to `dev`) — not independently verified** | [#102](https://github.com/rsinghal757/agentmem/pull/102) `3a55772` | `relay-nip11.test.ts`, `relay-silent-cap-ambiguity.test.ts`, `hosted-v1-v2-reseal-recovery.test.ts` |
| Focused follow-up Item 5 (raw IndexedDB E2E + CI browser jobs) | **Implemented (merged to `dev`) — not independently verified** | [#103](https://github.com/rsinghal757/agentmem/pull/103) `ae5cb51` | Hardening steps 5/8/9; CI `e2e-hardening` + `e2e-acceptance` |
| Adoption rollback history, stale V2 reseal race, short-note verify, daily createOnly | **Implemented (merged to `dev`) — not independently verified** | [#104](https://github.com/rsinghal757/agentmem/pull/104) `66157e5` | Matrix / reseal-recovery / create-only suites |
| CI Postgres image via ECR Public mirror | **Implemented (merged to `dev`) — not independently verified** | [#108](https://github.com/rsinghal757/agentmem/pull/108) `84486b8` | `public.ecr.aws/docker/library/postgres:16` in CI workflow |
| **Task 1** — P0 concurrency-safe guest adoption (all 4 encryption combos) | **Implemented (merged to `dev`) — not independently verified** | [#105](https://github.com/rsinghal757/agentmem/pull/105) `dfac00d` | `encrypted-guest-adoption-concurrency.test.ts` (6 races); `local-guest-adoption-concurrency.test.ts` |
| **Task 3** — Hosted V1→V2 migration lifecycle (resume after unlock/reload) | **Implemented (merged to `dev`) — not independently verified** | [#106](https://github.com/rsinghal757/agentmem/pull/106) `cb657cc` | `v1-v2-migration-lifecycle.test.ts`; Settings status + manual resume |
| **Task 2** — Relay completeness under silent REQ caps | **Implemented (merged to `dev`) — not independently verified** | [#107](https://github.com/rsinghal757/agentmem/pull/107) `bdd6440` | Soft `unverified_ambiguous` when NIP-11 `max_limit` unknown; keeps paging older history. `relay-silent-cap-ambiguity.test.ts`, `relay-revision-query-hard-cap.e2e.test.ts`, `RelaySyncStatusPanel.test.tsx`; docs: [`nip01-timestamp-pagination-completeness.md`](./nip01-timestamp-pagination-completeness.md) |
| Corrupt-V1 integrity-error guards (no schema flip on integrity failure) | **Implemented (merged to `dev`) — not independently verified** | [#111](https://github.com/rsinghal757/agentmem/pull/111) `289b5ac` | `note-migration.ts`, `upgrade-v1-envelopes-at-rest.ts`, `v1-v2-migration-lifecycle.ts` — errors, `complete:false`, no schema flip |
| Surface encrypted guest adoption failures in consent state/UI | **Implemented (merged to `dev`) — not independently verified** | [#110](https://github.com/rsinghal757/agentmem/pull/110) `771a603` | `rollback_conflict` + conflict list; guest passphrase unlocks retained encryption; failure persists across host-sync re-entry (no silent re-prompt) |
| Adoption rollback expunges unchanged create-only imports | **Implemented (merged to `dev`) — not independently verified** | [#109](https://github.com/rsinghal757/agentmem/pull/109) `d88497e` | Head + single adoption revision expunged so encrypted→plaintext rollback does not retain guest key; archived orphan revisions or other-writer changes still yield conflict |
| Playwright hosted V1→V2 interrupted resume in e2e-hardening | **Implemented (merged to `dev`) — not independently verified** | [#112](https://github.com/rsinghal757/agentmem/pull/112) `aec325d` | Postgres-seeded hosted V1 heads+history; interrupt after N CAS writes; new browser context; UI unlock; Settings complete; raw DB V2 bindings readable. Production wiring: hosted vault fetches attach accountless identity headers via `acceptanceFetch` (see Limitations); lifecycle host re-reads encryption on lock-epoch |
| Acceptance browser scenario: relays with `nip11MaxLimit: null` | **Implemented (merged to `dev`) — not independently verified** | [#113](https://github.com/rsinghal757/agentmem/pull/113) `a50cefb` | Asserts unverified/partial completeness UI + two-profile convergence |
| Wave 3 docs consolidation (single Status + Limitations) | **Implemented (merged to `dev`) — not independently verified** | [#114](https://github.com/rsinghal757/agentmem/pull/114) `c49e05c` | `docs/roadmap/17-wave3-acceptance-and-roadmap.md` one Status table |
| Deploy guard for `NEXT_PUBLIC_E2E_*` (opt-in never overrides deploy) | **Implemented (merged to `dev`) — not independently verified** | [#116](https://github.com/rsinghal757/agentmem/pull/116) `6447bd2` | `assert-e2e-hooks-allowed.ts` + `next.config.ts`; CI `AGENTMEM_ALLOW_E2E_HOOKS=1` for hardening bake |
| Acceptance flake fixes (step-13 undo; step-8 syncNow outbox flush lock + abandoned publishing recovery) | **Implemented (merged to `dev`) — not independently verified** | [#115](https://github.com/rsinghal757/agentmem/pull/115) `e3293e6` | Undo completion signal; outbox flush lock; abandoned `publishing` recovery |
| Outbox lock concurrency regression + abandoned-row recovery under real Web Lock | **Implemented (merged to `dev`) — not independently verified** | [#117](https://github.com/rsinghal757/agentmem/pull/117) `2ccd00f` | Outbox flush lock FIFO regression; recover abandoned rows only under a real Web Lock, else 2-minute lease |
| Acceptance step-4 editor-state waits (mvp-15-step) | **Implemented (merged to `dev`) — not independently verified** | [#118](https://github.com/rsinghal757/agentmem/pull/118) `4f8c4f6` | Wait Edit enabled → Day 1 in editor → after Save wait view mode + persisted text; same readiness on steps 9/15 + `createNoteViaRail` |
| Railway deploy markers shared by build guard + acceptance mode | **Implemented (merged to `dev`) — not independently verified** | [#119](https://github.com/rsinghal757/agentmem/pull/119) `ea943ca` | `RAILWAY_ENVIRONMENT_NAME` / `RAILWAY_ENVIRONMENT_ID` / `RAILWAY_PROJECT_ID` / `RAILWAY_DEPLOYMENT_ID` (plus existing Railway markers) via `hasRailwayDeployMarker`; unit tests per var for both call sites |
| Adoption rollback: no plaintext at rest when encryption key is retained | **Implemented (merged to `dev`) — not independently verified** | [#120](https://github.com/rsinghal757/agentmem/pull/120) `d485031` | Decide retain-vs-disable before restoring sealed snapshots; multi-note concurrent-edit regression + recovery + retry in `encrypted-guest-adoption-concurrency.test.ts` |
| Hosted storage requires authenticated identity (guests stay local-first) | **Implemented (merged to `dev`) — not independently verified** | [#121](https://github.com/rsinghal757/agentmem/pull/121) `cee5ae0` | `requireHostedUserId` on every `/api/vault/*` + chat history/threads; `/api/chat` rejects guest+`vaultMode:hosted`; gated `acceptance:` for #112; local-guest IndexedDB path unchanged |
| Adoption rollback retain-key exits reseal remaining plaintext (or report `plaintext_reseal_failed`) | **Implemented (merged to `dev`) — not independently verified** | [#122](https://github.com/rsinghal757/agentmem/pull/122) `fbd0fe7` | Partial seal + concurrent ciphertext on sibling note; full head/revision scan on both retain-key exits; Test 10 asserts no plaintext-restore fallthrough; `encrypted-guest-adoption-concurrency.test.ts` |
| Gate settings + Nostr identity for guests (client-only settings) | **Implemented (merged to `dev`) — not independently verified** | [#123](https://github.com/rsinghal757/agentmem/pull/123) `d6902fc` | `requireHostedUserId` on `/api/settings/inference`, `/api/settings/agent-permissions`, every `/api/identity/nostr/*`; guests persist prefs/consents/permissions/relays on-device; guest Nostr↔Clerk linking disabled in UI |
| **Item 1** — Zero plaintext before successful encrypted adoption (incl. retry after `plaintext_reseal_failed`) | **Implemented (merged to `dev`) — not independently verified** | [#124](https://github.com/rsinghal757/agentmem/pull/124) `bcea84f` | Success-path scan of all heads + `listAllRevisionsForUser`; CAS-reseal residual plaintext under dest key; refuse success if any remain. Tests 15–20 in `encrypted-guest-adoption-concurrency.test.ts` (failing-before on `d6902fc`: (b)/(c); (a)+final-sweep already green; 19–20 cover revision-only residual + gate-throw rollback) |
| Item 2 — BYOK guest adoption (rewrap under destination identity) | **Implemented (merged to `dev`) — not independently verified** | [#125](https://github.com/rsinghal757/agentmem/pull/125) `d83d088` | Guest BYOK unwrap + rewrap under Clerk AAD during adoption; rollback clears half-rewrapped destination slot; unreadable guest BYOK is not copied; changed-byte rollback leaves concurrent destination BYOK alone; `byok-guest-adoption.test.ts` |
| Item 3 — Signed-out guest encryption settings + sign-in gates for hosted AI | **Implemented (merged to `dev`) — not independently verified** | [#126](https://github.com/rsinghal757/agentmem/pull/126) `413991d` | Clerk+signed-out resolves `local-guest:` for encryption settings; zero hosted-policy calls; enable/disable/unlock local; sign-in gate for hosted vault / hosted inference without BYOK / hosted import (and 401 chat fallback) |

Squash-merged to `dev` on 2026-12-17/18 after `quality`, `e2e-hardening`, and `e2e-acceptance` passed (each PR): #108 → #105 → #106 → #107 → #111 → #110 → #109 → #112 → #113 → #114 → #116 → #115 → #117 → #118 → #119 `ea943ca` → #120 `d485031` → #121 `cee5ae0` → #122 `fbd0fe7` → #123 `d6902fc` → #124 `bcea84f` → #125 `d83d088` → #126 `413991d` → #127 `9645401`.

### Wave 3 feature summary (non-status)

- Repeatable two-profile, multi-relay Playwright acceptance suite under `e2e/` (`bun run test:e2e:acceptance`)
- Extended production-hardening Playwright suite (`bun run test:e2e:hardening`)
- Keyless / local-guest path; acceptance mode uses dedicated `acceptance:` user ids (never Clerk `user_*`)
- Acceptance identity + MockLanguageModelV3 inference stub (`src/lib/acceptance/`)
- Production guards: acceptance mode hard-disabled when any Railway deploy marker (`RAILWAY_ENVIRONMENT` / `RAILWAY_ENVIRONMENT_NAME` / `RAILWAY_ENVIRONMENT_ID` / `RAILWAY_PROJECT_ID` / `RAILWAY_DEPLOYMENT_ID` / `RAILWAY_PUBLIC_DOMAIN`) / `VERCEL_ENV=production` / real `CLERK_SECRET_KEY` is present
- Sync lifecycle: manual Sync always runs a fresh force-full cycle after in-flight kicks; UI clears stale “Sync cycle completed.” (`data-testid="sync-cycle-status"`)
- Agent edit audit awaits append on successful local mutations
- FNV-1a content hash (browser-safe; no `Bun.hash` in client ZIP import)
- `db:rollback:dev` exits cleanly after soft rollback (`requireJournalRemoval: true`)
- Hosted vault CAS: `EncryptionPolicyVaultStorage` delegates atomic `writeWithExpectedRevision` / `deleteWithExpectedRevision`
- BYOK base URL SSRF validation (https-only, no private/reserved hosts)
- Folder-deny path canonicalization shared with exclusions / vault paths
- Semantic retrieval: local hybrid BM25 + concept expansion offline; remote OpenAI-compatible embeddings when consented BYOK/embedding endpoint is configured (SSRF-validated), with graceful local fallback

## Limitations / Outstanding

- **No independent verification** of any row in the Status table (use the exact status phrase only)
- **No `main` merge** and **no production deployment** from this wave (`main` remains at `5ad0f11`)
- **No live Clerk / Stripe / public-relay** smoke
- Hosted Postgres “upgrade from production `main` dump” was **not** exercised
- Long-lived external relay / NIP-42 auth against public relays remains a follow-up ops concern
- In-browser neural / WebGPU embedding model weights remain deferred (see Semantic retrieval table)
- Hardening BYOK “Validate key” may fail against the real provider without live credentials; the gate asserts **no app HTTP 500s** and a handled UI validation **result** (not the button label)
- Keyless hardening step 8 does **not** exercise a Clerk account A→B switch UI (absent without Clerk); it proves app-written IndexedDB durability + scope isolation across reload/lock. Multi-account switch durability remains covered by unit tests in `durable-chat-account-lifecycle.test.ts`
- Hardening step 8 does not Send a chat turn (vault locked after offline cold-start refuses plaintext chat writes; no LLM stub); it proves the app-created `chat_threads` row via AgentDock “New conversation”
- **NIP-01 completeness constraint (not a missing feature):** timestamp+`limit` pagination cannot cryptographically prove relay exhaustion under silent REQ caps; see [`nip01-timestamp-pagination-completeness.md`](./nip01-timestamp-pagination-completeness.md). NIP-11 `max_limit` remains an advertisement, not a guarantee. Soft `unverified_ambiguous` is the honest outcome when caps cannot be proven.
- **#112 E2E limitations:** new browser context restores `storageState` (wrapped key persists; unlock is UI-only); test sets `agentmem:vault-persistence-mode=hosted` in localStorage because keyless UI blocks switching; interrupt uses gated hook (`NEXT_PUBLIC_E2E_HARDENING_V1V2=1`), not a mid-CAS page kill; historical revision plaintext checked via API decrypt, heads via UI; hardening runner phase 2 rebakes with gated `ACCEPTANCE_E2E` / `NEXT_PUBLIC_ACCEPTANCE_E2E` so hosted APIs see `acceptance:…` identity (guest headers alone never authorize hosted storage)
- **Hosted storage auth / `hostedStorageFetch`:** every `/api/vault/*` handler uses `requireHostedUserId` (Clerk session or gated acceptance identity only). `local-guest:…` via `x-agentmem-local-user-id` is rejected (401) for hosted read and write. `/api/chat` rejects guest + `vaultMode:"hosted"` before vault/settings storage access; `/api/chat/history` and `/api/chat/threads` use `requireHostedUserId` (local-mode guests use IndexedDB only via `client-chat-persistence`). Client hosted vault calls use `hostedStorageFetch` → `buildHostedStorageAuthHeaders` (acceptance header when `NEXT_PUBLIC_ACCEPTANCE_E2E=true`; otherwise `{}` / Clerk cookies). Acceptance identity remains gated exactly as in `acceptance-mode.ts` (never honored in a deploy context). The V1→V2 lifecycle host also re-reads the encryption setting on lock-epoch.
- **Deploy guard for `NEXT_PUBLIC_E2E_*`:** `next.config` refuses builds when any `NEXT_PUBLIC_E2E_*` is set in a deployment context (shared Railway markers including `RAILWAY_ENVIRONMENT_NAME` / `RAILWAY_ENVIRONMENT_ID` / `RAILWAY_PROJECT_ID` / `RAILWAY_DEPLOYMENT_ID`, plus `VERCEL_ENV=production|preview`), and also refuses ordinary `next build` unless `AGENTMEM_ALLOW_E2E_HOOKS=1` (CI/test-only; never overrides deploy). Covers `#112`’s `NEXT_PUBLIC_E2E_HARDENING_V1V2` and any sibling prefix vars (e.g. `NEXT_PUBLIC_E2E_UNDO_DELAY_MS`)
- **Remaining (hosted-auth follow-up):** no live Clerk-signed hosted vault smoke in CI (acceptance identity covers #112 only); keyless UI still blocks switching to hosted (by design); public accountless deployments that previously relied on guest-header hosted partitions must migrate callers to signed-in Clerk (or keep data local-first)
- **Guest settings / Nostr identity (resolved):** `/api/settings/inference`, `/api/settings/agent-permissions`, and every `/api/identity/nostr/*` use `requireHostedUserId`. Guests store inference prefs/consents, agent permissions, and relay settings on-device (localStorage via existing account-scoped drivers); client never calls those endpoints in guest mode. BYOK secrets remain client-only. Guest Nostr↔Clerk linking is disabled in UI (linking inherently needs hosted identity); local Nostr signer/keys still work on-device.
- **Adoption rollback key-retain path:** when rollback keeps the destination wrap because surviving ciphertext depends on it, sealed destination heads/revisions are left encrypted (not restored to pre-adoption plaintext). Both retain-key exits scan every head/revision and CAS-reseal remaining plaintext (or emit `plaintext_reseal_failed`). Full plaintext snapshot restore still applies only when encryption is fully disabled and the key is removed.
- **Encrypted adoption success gate (Item 1):** before reporting success, encryption-enabled destinations are scanned (all heads + `listAllRevisionsForUser`) and residual plaintext is CAS-resealed under the destination key. A retry after `plaintext_reseal_failed` must repair leftover plaintext or fail — never succeed with plaintext at rest.

## Hardening Pass (Items 1–8) — reference

| Item | Scope | Where covered |
|------|--------|---------------|
| **1** | Encrypted offline cold-start fail-closed binding | Unit: `offline-encryption-binding.test.ts`; E2E: `test:e2e:hardening` steps 6–7 |
| **2** | Consent-based encrypted guest adoption + full destination rollback (wrap + encryption-on flag) + consent-gate clear without stale guest re-bind | Unit: `encrypted-guest-adoption.test.ts`, `account-scope-host-sync.test.ts` |
| **3** | Durable local chats across logout / account switch | Unit: `durable-chat-account-lifecycle.test.ts`; E2E hardening step 8 |
| **4** | Atomic note + revision reads | Unit: `atomic-note-snapshot.test.ts` |
| **5** | Accountless production (no Clerk 500s) + guest BYOK/settings with **explicit** consent | Unit: `accountless-production.test.ts`, `byok-local-consent.test.ts`, `InferenceSettingsPanel.test.tsx`, `resolve.test.ts`; E2E hardening steps 1, 3, 4 |
| **6** | Relay sync never false-complete under silent/hard REQ caps | Unit/E2E-style: `relay-revision-query.test.ts`, `relay-revision-query-hard-cap.e2e.test.ts`, `relay-sync-completeness.test.ts` |
| **7** | Hosted V2 encryption dual-CAS atomicity (missing note rolls back revision write) | Unit: `hosted-v2-encryption-atomicity.test.ts`, `cas-routes.test.ts` |
| **8** | Ordinary production build + real SW + encrypted offline cold-start E2E | `bun run test:e2e:hardening` (9/9) + `bun run test:e2e:acceptance` (15/15); both also in GitHub Actions CI |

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

In accountless mode (no Clerk keys), any anonymous client can supply an `x-agentmem-local-user-id: local-guest:…` header. That id is **not** a cryptographic identity — it is a client-claimed partition key for **on-device** data only. Hosted `/api/vault/*`, chat history/threads, settings inference/permissions, and `/api/identity/nostr/*` reject guest-ID-only requests via `requireHostedUserId`.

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
| `quality` | typecheck / lint / unit tests / drizzle / build | Postgres service via ECR Public mirror `public.ecr.aws/docker/library/postgres:16` (`agentmem_ci`) |
| `e2e-hardening` | `bunx playwright install --with-deps chromium` then `bun run test:e2e:hardening` | Ordinary production bake; **no** Clerk / acceptance secrets; timeout 20m |
| `e2e-acceptance` | `bunx playwright install --with-deps chromium` then `bun run test:e2e:acceptance` | Acceptance stubs only; **no** Clerk keys; timeout 20m |

## What the E2E suites stub (honest)

| Surface | 15-step acceptance | Hardening Item 8 |
|---------|--------------------|------------------|
| LLM | In-process `MockLanguageModelV3` via acceptance inference | Not exercised (no agent turn) |
| Relays | Local in-process NIP-01 WebSocket relays (incl. `nip11MaxLimit: null` scenario) | Not started for Item 8; #112 hosted V1→V2 interrupt uses Postgres seed, not relays |
| Auth | `ACCEPTANCE_E2E` + `acceptance:…` headers (Clerk skipped) | Item 8: ordinary accountless guest (`local-guest:…`); #112 phase: gated `acceptance:…` for hosted vault only; Clerk keys absent |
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

## Local / CI checks run

Historical local gates exercised during Wave 3 hardening (describe what was run — not an independent-verification claim):

| Gate | Typical result | Evidence |
|------|----------------|----------|
| `bun install --frozen-lockfile` | Pass | local install |
| Fresh-DB migrations | Pass | `bun run db:migrate` |
| Non-destructive rollback + re-upgrade | Pass | `bun run db:rollback:dev` then `bun run db:migrate`; `bunx drizzle-kit check` |
| `bun run typecheck` | Pass | terminal output |
| `bun run lint` | Pass | terminal output |
| `CI=true bun test` | Pass | terminal output |
| `bunx drizzle-kit check` / `generate` | Pass / no schema drift | terminal output |
| `bun run build` | Pass | terminal output |
| 15-step two-profile multi-relay E2E | 15 / 15 | `artifacts/mvp-15-step-acceptance.log.md` + clean process teardown |
| Production + real SW + encrypted offline cold-start + raw IDB | 9 / 9 | `artifacts/production-hardening-acceptance.log.md` + clean process teardown |
| GitHub Actions `quality` + `e2e-hardening` + `e2e-acceptance` | Wired; PRs #105–#118 squash-merged after these jobs passed | `.github/workflows/ci.yml` parallel jobs (no Clerk secrets; no Railway deploy marker env vars) |

### 15-step E2E checklist

1. Open without mandatory hosted account — covered by acceptance suite  
2. Create local knowledge vault — covered (`acceptance:` id)  
3. Import Obsidian notes — covered  
4. Read/edit offline — covered  
5. Search + knowledge graph — covered  
6. Connect Nostr identity — covered  
7. Configure relays (≥2) — covered  
8. Synchronise to another device (ciphertext on wire) — covered  
9. Resolve simultaneous offline edits (Keep both; both bodies preserved) — covered  
10. Configure Chutes / BYOK in Settings UI (persist) — covered  
11. Ask agent about selected knowledge (answer distinct from note text) — covered  
12. Create/update atomic note via agent — covered  
13. Inspect and reverse (undo) — covered  
14. Export Markdown ZIP — covered  
15. Continue with AI + network offline; read/edit still works — covered  

### Hardening Item 8 checklist

1. Ordinary production load + local vault (no `ACCEPTANCE_E2E`, no Clerk) — covered  
2. Real service worker registers and activates — covered  
3. Guest settings: agent folder permissions + exclusions (zero 500s) — covered  
4. BYOK configuration with explicit consent + validate result message (zero HTTP 500s) — covered  
5. Enable local vault encryption + save encrypted note + **raw IDB ciphertext envelope** — covered  
6. Encrypted offline cold-start fail-closed before unlock — covered  
7. Unlock offline and read/edit encrypted note — covered  
8. App-written durable local chat in real IndexedDB across reload + runtime secret teardown + account-scope isolation (keyless; no Clerk multi-account UI) — covered  
9. Create-only collision UI (**Open existing note** / **Choose another name**) + raw IDB non-overwrite — covered  

## Bugs fixed in Wave 3 cleanup (historical)

1. Hosted save CAS bypassed via `EncryptionPolicyVaultStorage` wrapper → atomic CAS delegated  
2. BYOK `x-agentmem-byok-base-url` SSRF → strict public https validation + HTTP 400  
3. Folder-deny backslash / `..` bypass → shared canonical path normalizer  
4. `ACCEPTANCE_E2E` trusted in production-like hosts → hard-disable + `acceptance:` ids only  
5. Weak E2E assertions (conflict / agent answer / BYOK / offline) + orphan `next-server` teardown  
6. Roadmap doc referenced non-existent `/opt/cursor/artifacts/…` paths → removed; stubs documented  
7. Remote embeddings module unused → wired into semantic/hybrid search with local fallback  
8. `KeylessAccountScopeHost` leaked window listeners; BYOK wrap AAD unbound to userId; rollback default soft  

## Focused hardening follow-up Items 1–5 — reference

| Item | PR | What landed | Coverage |
|------|-----|-------------|----------|
| **1** | [#101](https://github.com/rsinghal757/agentmem/pull/101) | Guest→destination encryption adoption matrix (all 4 plaintext/encrypted combos); raw IDB ciphertext/AAD check before finalize; full wrap + encryption-on rollback | Unit: `encrypted-guest-adoption-matrix.test.ts` |
| **2** | [#101](https://github.com/rsinghal757/agentmem/pull/101) | Atomic create-only note creation (IndexedDB txn, Postgres conditional insert, API `createOnly` → 409 `NOTE_ALREADY_EXISTS`, UI Open existing / Choose another name) | Unit: `create-only-atomicity.test.ts`, `route.put.test.ts`; browser: hardening step 9 |
| **3** | [#102](https://github.com/rsinghal757/agentmem/pull/102) | NIP-11 silent/hard REQ-cap completeness (`verified_complete` / `unverified_ambiguous` / `incomplete_capped`); never false-completes | Unit: `relay-nip11.test.ts`, `relay-silent-cap-ambiguity.test.ts` |
| **4** | [#102](https://github.com/rsinghal757/agentmem/pull/102) | Hosted V1→V2 reseal recovery (idempotent/resumable; asymmetric tip heal; local dual-CAS) | Unit: `hosted-v1-v2-reseal-recovery.test.ts` |
| **5** | [#103](https://github.com/rsinghal757/agentmem/pull/103) | Raw IndexedDB inspection of **app-written** records in Playwright + wire both browser suites into GitHub Actions | Hardening steps 5/8/9; CI jobs `e2e-hardening` + `e2e-acceptance` |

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
