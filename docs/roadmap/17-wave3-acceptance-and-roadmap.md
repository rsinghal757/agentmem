# Wave 3 — Final acceptance & roadmap honesty

**Status:** Implemented + Verified — Hardening Pass Items 1–8 follow-up on branch targeting `dev`  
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
| **3** | Durable local chats across logout / account switch | Unit: `durable-chat-account-lifecycle.test.ts`; E2E hardening step 8 (browser IndexedDB persistence across reload + runtime secret teardown in keyless builds) |
| **4** | Atomic note + revision reads | Unit: `atomic-note-snapshot.test.ts` |
| **5** | Accountless production (no Clerk 500s) + guest BYOK/settings with **explicit** consent (no auto-mint, no swallow of `CONSENT_REQUIRED`) | Unit: `accountless-production.test.ts`, `byok-local-consent.test.ts`, `InferenceSettingsPanel.test.tsx`, `resolve.test.ts`; E2E hardening steps 1, 3, 4 |
| **6** | Relay sync never false-complete under silent/hard REQ caps (real `queryEventsPage` + local WebSocket) | Unit/E2E-style: `relay-revision-query.test.ts`, `relay-revision-query-hard-cap.e2e.test.ts`, `relay-sync-completeness.test.ts` |
| **7** | Hosted V2 encryption dual-CAS atomicity (missing note rolls back revision write) | Unit: `hosted-v2-encryption-atomicity.test.ts`, `cas-routes.test.ts` |
| **8** | Ordinary production build + real SW + encrypted offline cold-start E2E | `bun run test:e2e:hardening` (8/8) + re-verify `bun run test:e2e:acceptance` (15/15) |

### What Item 8 genuinely exercises

- Ordinary production bake: `NEXT_PUBLIC_ENABLE_LOCAL_VAULT=true`, **no** `ACCEPTANCE_E2E` / `NEXT_PUBLIC_ACCEPTANCE_E2E`, **no** Clerk publishable/secret keys → guest ids are `local-guest:…`
- Real service worker registration & activation (`navigator.serviceWorker.ready` / active `sw.js`)
- Guest agent folder permissions + note exclusions persist without Clerk
- BYOK save **with explicit consent checkbox** + Validate click asserting the real validation result/status (not the idle “Validate key” button label); zero app HTTP 500s (live provider probe may fail closed in UI without real keys)
- Local vault encryption enable → encrypted note write → lock / offline SW cold-start reload → plaintext **not** exposed → unlock offline → read/edit → reload still fail-closed
- Step 8: durable local chat thread seeded into IndexedDB survives reload + vault-session lock (keyless builds have no Clerk multi-account switch UI; this is the browser-level durability check)
- Clean process-group teardown (no orphan listeners on the hardening port)

### Accountless `local-guest:` header trust boundary

In accountless mode (no Clerk keys), any anonymous client can supply an `x-agentmem-accountless-user-id: local-guest:…` header. That id is **not** a cryptographic identity — it is a client-claimed storage partition key.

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
bun run test:e2e:hardening    # 8/8 + clean teardown
```

## What the E2E suites stub (honest)

| Surface | 15-step acceptance | Hardening Item 8 |
|---------|--------------------|------------------|
| LLM | In-process `MockLanguageModelV3` via acceptance inference | Not exercised (no agent turn) |
| Relays | Local in-process NIP-01 WebSocket relays | Not started |
| Auth | `ACCEPTANCE_E2E` + `acceptance:…` headers (Clerk skipped) | Ordinary accountless guest (`local-guest:…`); Clerk keys absent |
| Service workers | **Blocked** (`serviceWorkers: "block"`) | **Allowed** (real SW register/activate + offline shell) |
| BYOK validate | Settings save/persist; probe may be mocked | Save with explicit consent + Validate UI result message; probe hits network and may error without live keys |
| Encryption / SW cold-start | Not covered | Covered end-to-end |
| Durable chats | Not covered | Step 8: real-browser IndexedDB persistence across reload (not a unit-test source read) |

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
| Production + real SW + encrypted offline cold-start | **8 / 8 PASS** | `artifacts/production-hardening-acceptance.log.md` + clean process teardown |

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
5. Enable local vault encryption + save encrypted note — PASS  
6. Encrypted offline cold-start fail-closed before unlock — PASS  
7. Unlock offline and read/edit encrypted note — PASS  
8. Durable local chat IndexedDB persistence across reload + runtime secret teardown (keyless; no Clerk multi-account UI) — PASS  

## Outstanding / remaining limitations (honest)

- **No `main` merge** and **no production deployment** from this hardening pass
- **No live Clerk / Stripe / public-relay** smoke
- Hosted Postgres “upgrade from production `main` dump” was **not** exercised
- Long-lived external relay / NIP-42 auth against public relays remains a follow-up ops concern
- In-browser neural / WebGPU embedding model weights remain deferred (see table above)
- Hardening BYOK “Validate key” may fail against the real provider without live credentials; the gate asserts **no app HTTP 500s** and a handled UI validation **result** (not the button label)
- Keyless hardening step 8 does **not** exercise a Clerk account A→B switch UI (that UI is absent without Clerk); it proves IndexedDB durability across reload/lock instead. Multi-account switch durability remains covered by unit tests in `durable-chat-account-lifecycle.test.ts`

## Bugs fixed in Wave 3 verification cleanup

1. Hosted save CAS bypassed via `EncryptionPolicyVaultStorage` wrapper → atomic CAS delegated  
2. BYOK `x-agentmem-byok-base-url` SSRF → strict public https validation + HTTP 400  
3. Folder-deny backslash / `..` bypass → shared canonical path normalizer  
4. `ACCEPTANCE_E2E` trusted in production-like hosts → hard-disable + `acceptance:` ids only  
5. Weak E2E assertions (conflict / agent answer / BYOK / offline) + orphan `next-server` teardown  
6. Roadmap doc referenced non-existent `/opt/cursor/artifacts/…` paths → removed; stubs documented  
7. Remote embeddings module unused → wired into semantic/hybrid search with local fallback  
8. `KeylessAccountScopeHost` leaked window listeners; BYOK wrap AAD unbound to userId; rollback default soft  

## Follow-up hardening audit fixes (this PR)

1. Real relay `queryEventsPage` + drain logic detects silent/hard REQ caps (NOTICE + same-timestamp heuristics); never false-completes Scenarios A/B  
2. BYOK consent: no pre-tick on settings failure; no swallow of `CONSENT_REQUIRED`; no server-side auto-mint in local/accountless `resolve.ts`  
3. Encrypted guest adoption rollback restores destination wrap + encryption-on flag  
4. Consent gate clear commits clerk remembered id before clear so subscribers do not re-bind the stale guest  
5. Dual CAS missing-note path aborts the transaction (revision write rolled back)  
6. Hardening E2E step 4/8 + roadmap honesty (including `local-guest:` trust boundary)
