# Active Context: Obsidian Memory Agent

## Final correctness Task 3 — hosted V1→V2 production lifecycle (2026-12-16)

- Merged to `dev` at `cb657cc26d5990ee4edee39bb00a03eae0ae0f56` (PR #106): wire resumable `upgradeV1EnvelopesToV2` into ordinary unlock lifecycle (`runUpgradeV1EnvelopesToV2AtRest`, `resumeV1V2MigrationIfNeeded`, `V1V2MigrationLifecycleHost` on WorkspaceShell + OfflineWorkspaceShell). Auto-detect leftover V1 heads+revisions (local + hosted CAS); idempotent across unlock/reload; skip on lock/pending rotation/account mismatch; never mark complete while V1 or integrity errors remain; schema marker `0xmem.vault.note-cipher-schema` flips only after data plane done and hosted policy confirmed. Recoverable runtime snapshot + Settings status/resume. Lifecycle acceptance: `v1-v2-migration-lifecycle.test.ts` (interrupt → destroy session → unlock → auto-resume). **Implemented (merged to `dev`) — not independently verified**; no main merge / deploy.

## Final correctness pass Task 1 — concurrency-safe guest adoption (2026-12-16)

- **Implemented (merged to `dev` via [#105](https://github.com/rsinghal757/agentmem/pull/105) @ `dfac00d`) — not independently verified.** P0 concurrency-safe guest adoption across all 4 encryption combinations. Plaintext→plaintext `adoptLocalGuestVaultOnSignIn` requires `writeCreateOnly` (fail closed). Encrypted path: create-only imports; record identity only while plaintext still matches; incremental seal CAS rollback records; retain wrap + enable encryption when ciphertext survives. Regressions: `encrypted-guest-adoption-concurrency.test.ts` + `local-guest-adoption-concurrency.test.ts` (plaintext TOCTOU fails on `fbdf621`).

## Final correctness Task 2 — false relay completeness (2026-12-16)

- Branch `cursor/relay-false-completeness-7c8e` targeting `dev` (PR #107): P1 fix so silent REQ caps of 1, below-pageSize, and pageSize(=200) never yield `verified_complete`; empty-below-boundary is not exhaustion proof; soft `unverified_ambiguous` freezes watermarks, keeps partial data + reconciliation, surfaces `completenessAmbiguous` in sync status. Docs: `nip01-timestamp-pagination-completeness.md`. Stay out of guest-adoption + hosted V1→V2. **Implemented in #107 — not independently verified.**

## Verification follow-up (A1/R1/A2/C1/P3) (2026-12-12)

- Branch `cursor/verification-followup-fixes-b906` targeting `dev` @ `ae5cb51`: surgical fixes from independent re-verification. (P1 A1) encrypted→plaintext adoption rollback snapshots/restores destination revision history (not only note heads) before deleting dest key. (P1 R1) asymmetric V1→V2 reseal recovery refuses when live head `revisionId` advanced (`HostedV2ResealConflictError`); same guard in note-migration asymmetric heal. (P2 A2) raw plaintext-leak check skips empty/short strings that false-positive against envelope prefix/base64; requires parseable envelope + round-trip. (P2 C1) Desk daily journal uses `createOnly: true` and opens existing on `VaultNoteAlreadyExistsError`. (P3) adoption passphrases no longer `.trim()`. Permanent regressions in matrix / reseal-recovery / create-only suites. Silent relay-cap logic untouched.

## Hardening follow-up PR 3 — Item 5 (2026-12-12)

- Branch `cursor/raw-idb-e2e-ci-aa07` targeting `dev` @ `3a55772` (includes #101+#102): (Item 5) Upgrade `production-hardening.e2e.ts` with genuine raw IndexedDB inspection of app-written records — (a) encrypted vault `agentmem-vault`/`notes` asserts `0xmem:enc:v1:` envelope and no plaintext after UI save; (b) durable local chats written via AgentDock “New conversation” into real `agentmem-chat`/`chat_threads`, survive reload+lock, isolated by `${local-guest:…}\0local` scope; (c) create-only collision UI Open existing / Choose another name with raw IDB byte-identical non-overwrite. Wire `e2e-hardening` + `e2e-acceptance` GitHub Actions jobs (Playwright Chromium, no Clerk secrets) parallel with `quality`. Roadmap `17-wave3-acceptance-and-roadmap.md` documents follow-up Items 1–5.

## Hardening follow-up PR 2 — Items 3 & 4 (2026-12-12)

- Branch `cursor/relay-cap-v1v2-reseal-18ab` targeting `dev` @ `8022232` (rebased onto #101): (Item 3) NIP-11 `limitation.max_limit` best-effort fetch/cache + explicit pull completeness (`verified_complete` / `unverified_ambiguous` / `incomplete_capped`); L1 silent-cap never claims verified completeness or advances watermarks; soft ambiguous keeps reconciliation eligible without fatal sync phase; uncapped same-second with NIP-11 headroom stays verified. (Item 4) Idempotent/resumable hosted V1→V2 reseal (`resealHostedHeadToV2` recover already-v2 / asymmetric tip heal; `upgradeV1EnvelopesToV2` with interrupt hooks + schema flip); HostedCas 409→outcome; local dual-CAS reseal. Regressions: `relay-nip11.test.ts`, `relay-silent-cap-ambiguity.test.ts`, `hosted-v1-v2-reseal-recovery.test.ts`.

## Hardening follow-up Items 1 & 2 (2026-12-12)

- Branch `cursor/hardening-guest-adoption-create-only-4ee6` targeting `dev` @ `55641fe` (merged as #101 / `8022232`): (1) All 4 guest→destination encryption adoption combinations — plaintext/plaintext, plaintext/encrypted, encrypted/plaintext (seal existing dest notes before enabling encryption), encrypted/encrypted with distinct passphrases; raw IDB ciphertext/AAD verification before finalize; full rollback of notes/key/encryption-on. (2) Atomic create-only note creation across IndexedDB (single txn), Postgres (conditional insert), API `createOnly` → 409 `NOTE_ALREADY_EXISTS`, UI Open existing / Choose another name. Permanent regressions in `encrypted-guest-adoption-matrix.test.ts` + `create-only-atomicity.test.ts` + `route.put.test.ts`.

## PR #99 re-verification cleanup (2026-12-12)

- Branch `cursor/relay-hardcap-scope-cleanup-0f2b` targeting `dev` @ `2cdcc3d`: surgical fixes from independent re-verification — (P1) stop false `pagination_relay_hard_cap` on uncapped same-second edits (require real truncation/NOTICE/consecutive silent-cap signal); (P2) `syncAccountScopeFromAuth` takes `isCancelled` and guards commits; (P3) restore `onnotice` after each page query; (P3) roadmap header `x-agentmem-local-user-id`. Regressions: uncapped 2-same-second initial+incremental complete + cursor advance; cancelled mid-flight sync does not overwrite account B.

## Hardening audit follow-up (2026-12-12)

- Branch `cursor/hardening-audit-followup-f245` targeting `dev` @ `0c287b3`: fixes independent hardening verification P1/P2 findings with permanent regressions. (P1-6) Real `queryEventsPage` NOTICE/`truncated` + same-timestamp silent-cap drain (`relay-revision-query-hard-cap.e2e.test.ts` Scenarios A/B/C). (P1-5) BYOK consent: no pre-tick on settings failure, no swallow of `CONSENT_REQUIRED`, no server auto-mint; explicit client consent headers + `0xmem.inference.provider-consents.v1`. (P2) Adoption rollback restores destination wrap/encryption-on; consent-gate clear commits clerk id before clear; dual-CAS missing note aborts txn; hardening E2E steps 4/8 + roadmap `local-guest:` trust boundary. BYOK validate probe now aborts after 15s; step 4 asserts real outcome text (incl. Chutes rejected), never the idle Validate button. Verified: typecheck/lint/1115 tests/drizzle/build/acceptance 15/15/hardening 8/8.

## Hardening PR C / Item 8 (2026-12-12)

- Branch `cursor/production-hardening-acceptance-a334` targeting `dev` (from `d8d6e4c` with #96+#97): extended Playwright suite `e2e/acceptance/production-hardening.e2e.ts` + `bun run test:e2e:hardening` runs ordinary production build/start **without** `ACCEPTANCE_E2E`/Clerk, allows real service workers, asserts guest settings + BYOK with zero HTTP 500s, encrypted offline cold-start fail-closed then unlock/edit offline, confirms durable-chat coverage from #96, clean port teardown. Roadmap `docs/roadmap/17-wave3-acceptance-and-roadmap.md` records Items 1–8 + honest remaining limitations. Minimal `data-testid`s on vault unlock/enable/lock + offline bind-required.

## Hardening: atomic reads, accountless prod, sync caps, V2 enc (2026-12-12)

- Branch `cursor/hardening-atomic-reads-accountless-sync-enc-6fa9` targeting `dev` (from `cd71b5a`, rebased onto #96): (4) `readNoteSnapshot` / `readVaultNoteSnapshot` — IndexedDB single readonly txn + Postgres single SELECT; wired through files POST, vault client, agent `executeVaultRead`, decorators. (5) Accountless production without Clerk keys — `AccountlessIdentityProvider`, guarded Clerk `auth()`, guest header + BYOK local consent synthesis; regressions in `accountless-production.test.ts`. (6) Relay sync never reports complete under REQ hard-caps / same-ts / max-pages — explicit `truncated` on page outcomes + `seenTruncatedPage` drain; incompleteness surfaced. (7) Hosted V2 encryption dual CAS (`compareAndSetNoteAndRevision` + `/api/vault/encryption/cas/head`) with validated conditional updates / typed conflict; `hosted-v2-encryption-atomicity.test.ts`.

## Encrypted offline hardening (2026-12-12)

- Branch `cursor/encrypted-offline-hardening-51b5` targeting `dev`: (1) offline cold-start fail-closed encryption binding (`offline-encryption-binding`, `EncryptedVaultStorage` refuses plaintext when wrap bound / unbound, `KeylessAccountScopeHost` on `/offline`). (2) Consent-based encrypted guest adoption (`encrypted-guest-adoption` + consent gate UI; decrypt → reseal → verify; abort without switch). (3) Durable local chats preserved across logout/account switch (teardown clears runtime secrets only). Permanent regressions in `offline-encryption-binding.test.ts`, `encrypted-guest-adoption.test.ts`, `durable-chat-account-lifecycle.test.ts`.

## Wave 3 verification cleanup (2026-12-12)

- Branch `cursor/wave3-verification-cleanup-a3be` targeting `dev`: P1 hosted CAS through `EncryptionPolicyVaultStorage`, BYOK SSRF (`validatePublicHttpsUrl`), shared path canonicalizer (folder-deny backslash/`..` bypass), acceptance production guards + `acceptance:` ids, tightened 15-step E2E + process-group teardown, roadmap honesty (no `/opt/cursor/artifacts` claims; stubs documented), remote embeddings wired into hybrid search with local fallback, Keyless listener cleanup, BYOK wrap AAD bound to `userId`, `db:rollback:dev` `requireJournalRemoval: true`.

## Wave 3 Final Acceptance & Roadmap (2026-12-12)

- Branch `cursor/wave3-acceptance-roadmap-096d` targeting `dev`: repeatable 15-step two-profile multi-relay Playwright E2E (`e2e/`, `bun run test:e2e:acceptance`), acceptance identity/inference stubs, keyless local-guest hardening, sync force-full + stale sync-status fixes, roadmap honesty docs (`docs/roadmap/17-wave3-acceptance-and-roadmap.md`, updated `09`/`10`). Outstanding: `main` cut, production deploy, live Clerk/Stripe/public-relay smoke.

## Wave 3 / P2-4 Folder-level agent permissions & note exclusions (2026-12-12)

- Branch `cursor/folder-agent-permissions-6366` targeting `dev`: per-folder agent levels (`read-write` / `read-only` / `ask` / `deny`) with most-specific-prefix precedence; hard note/path exclusions (prefixes + simple globs) enforced on read/write/search/list/context; account-scoped settings via `0xmem.agent.settings.v1` + `getAccountScopedStorageDriver`; Settings UI to add/edit/remove folder rules and exclusions; typed `denialCode` on `AgentPermissionDeniedError`. Permanent regressions in `src/lib/agent/permissions/folder-permissions.test.ts`.

## Wave 3 / P2-1 Accountless local-first onboarding (2026-12-12)

- Branch `cursor/accountless-local-first-1402` targeting `dev`: brand-new users can enter a local guest vault (`local-guest:<uuid>`) from Landing / `/offline` without Clerk. Guest scope uses Wave 1 `::user:<id>` isolation; local mode blocks hosted vault switching until sign-in; signing in adopts guest notes + scoped keys into the Clerk user without leaking to Account B. Permanent regressions in `src/lib/account/local-guest-onboarding.test.ts`.

## Wave 2 verification follow-up (2026-12-12)

- Branch `cursor/wave2-verification-followup-8440` targeting `dev` (rebased onto `b2eee6f` after P2-2 / P2-3 / P2-5): fixes seven independent verification findings. (1) Atomic `expectedRevisionId` CAS inside DB/IDB/memory transactions via `writeWithExpectedRevision` / `deleteWithExpectedRevision`. (2) Relay pull keeps paginating under hard caps instead of treating `sorted.length < limit` as complete. (3) Undo delete compares against tombstone `currentRevisionId`. (4) Agent mutations require `expectedRevisionId` or session-tracked revision from `vault_read` (no silent overwrite). (5) Chat thread `preview` sealed when vault encryption is active. (6) Revision decrypt fallback without `revisionId` limited to delete/move. (7) Dev migration rollback matches journal `when`/`created_at` (hash-drift safe) + `db:rollback:dev`. Permanent regressions across wave2/relay/chat/crypto/migration suites.

## Wave 3 / P2-5 Meaningful semantic retrieval (2026-12-12)

- Branch `cursor/semantic-retrieval-p2-5-8492` targeting `dev`: upgrades retrieval beyond naive `hash-vector` feature hashing. Default offline backend is `local-dense` (concept-lexicon dense vectors + residual n-grams). Hybrid mode uses BM25 + dense **RRF** with synonym query expansion. `retrievalMeta` reports backend/fusion and never advertises hash-vector as neural. Remote OpenAI-compatible embeddings are pluggable but fail closed without explicit consent. Search index version bumped to **3**. Permanent regressions in `src/lib/vault/retrieval/semantic-retrieval.test.ts`.

## Wave 3 / P2-3 BYOK inference credentials (2026-12-12)

- Branch `cursor/byok-inference-credentials-b28d` targeting `dev`: account-scoped encrypted BYOK credential store (`0xmem.inference.byok.v1` + mode key), Settings UI for OpenAI / Anthropic / OpenRouter / Chutes / OpenAI-compatible custom base URL, per-request pass-through headers on `/api/chat` (never persisted server-side), `InferenceConsentState` + `/api/inference/status` distinguish `hosted` vs `byok`, teardown clears in-memory session, permanent regressions in `src/lib/inference/credentials/byok.test.ts`.

## Wave 3 / P2-2 Offline full-text search & graph navigation (2026-12-12)

- Branch `cursor/offline-search-graph-0acd` targeting `dev`: local FTS indexes path + headings (search index v2), ranked snippets, sidebar + ⌘K/Ctrl+K command palette wired to `useVaultSearch`; graph extracts markdown links + folder metadata, neighborhood focus/tag/folder/orphan filters, backlinks UI + `/api/vault/backlinks`, offline Connections via `/offline?view=graph`. Permanent regressions in `src/lib/vault/offline-search-graph.test.ts`.

## Wave 2 / P1-2 Concurrent edits & expectedRevisionId (2026-12-12)

- Branch `cursor/expected-revision-cas-7c9d` targeting `dev`: optimistic concurrency via `expectedRevisionId` on editor saves, agent write/link/delete, approval apply, and undo. Stale mutations throw `VaultRevisionConflictError` and preserve divergent content (orphan branch tip when supported, else conflict sibling path). `vault_read` / file read APIs expose `currentRevisionId`; PUT `/api/vault/files` returns 409 on conflict. Permanent regression suite `src/lib/vault/expected-revision-cas.test.ts`.

## Wave 2 / P1-4 Encryption consistency (2026-12-12)

- Branch `cursor/encryption-consistency-p1-4-2500` targeting `dev`: hosted encrypted writes reseal to **v2** envelopes after note/revision ids exist (`writeHostedEncryptedNote` / `resealHostedHeadToV2` + PUT returns `noteId`/`currentRevisionId`); merge/move paths reseal heads to v2; wrapped-key **import** (`VaultKeySession.importWrappedKey` + settings UI) for fresh-device recovery; permanent regressions in `encryption-consistency-p1-4.test.ts`.

## Wave 1 verification follow-up (2026-12-12)

- Branch `cursor/wave1-verification-followup-0073` targeting `dev` (rebased onto `bd801b3` after P1-1 / P1-5 / P1-3 landed): fixes five Wave 1 verification findings. (1) Relay sync hook reads account-scoped relay settings so local edits enqueue to the outbox. (2) Inference consent starts fail-closed (`checking`/`unavailable`) and refreshes on focus/visibility/consent-changed after settings save. (3) Agent audit IndexedDB v2 migrates legacy plaintext `previousContent`/`nextContent` off disk. (4) Local chat IndexedDB encrypts `content`/`parts` when vault encryption is active and clears on account teardown. (5) Completed local tool outputs persist to the originating thread when the user switches away mid-execution. Permanent regression tests for all five.

## Wave 2 / P1-3 Migration safety (2026-12-12)

- Branch `cursor/migration-safety-p1-3-120f` targeting `dev`: fixed fresh-DB Drizzle chain (`0001` ambiguous CTE columns + path UPDATE CTE scope), expand-and-contract `note_id DEFAULT gen_random_uuid()` for origin/main writer compatibility (`0006`/`0011` + ensure helper), non-destructive down migrations under `src/db/migrations/down/`, rollback harness + live regression tests in `migration-safety.test.ts`. CI runs Postgres so live migration tests execute.

## Wave 2 / P1-5 Empty notes vs missing files (2026-12-12)

- Branch `cursor/empty-vs-missing-p1-5-f989` targeting `dev`: empty note content (`""`) is strictly distinct from missing notes (`null` / 404). Fixed truthiness conflation in hosted POST `/api/vault/files`, local `vaultClientReadFile`, agent `vault_read`/`vault_link`, `NoteDocument`, encrypted move, revision CAS fallback, sealing/count/purge paths, Desk journal seeding (`VaultFileNotFoundError` only), and conflict merge empty drafts. Permanent regression suite `src/lib/vault/empty-vs-missing.test.ts` + `route.post.test.ts`. **891** tests.

## Wave 2 / P1-1 Relay sync completeness (2026-12-12)

- Branch `cursor/relay-sync-completeness-2715` targeting `dev`: harden Nostr relay pull so premature CLOSE, missing EOSE (timeout), pagination truncation, and partial multi-relay hydration never advance `lastSyncedAt`, reconcile checkpoints, or report success. `querySingleRelayPage` defers EOSE vs CLOSE (nostr-tools pool conflates them) and keeps synthetic EOSE beyond the page timeout; `pullRevisionsFromRelaysWithCursors` / `runRelaySyncCycle` expose `complete` / `syncComplete` and skip checkpoints on incomplete pulls. Permanent regressions in `relay-sync-completeness.test.ts`.

## Wave 1 / P0-1 Account isolation (2026-12-12)

- Branch `cursor/account-isolation-p0-baeb` targeting `dev`: scopes Nostr signer, vault wrap/session, relay settings/sync consent, and offline vault id to `logicalKey::user:<userId>`; `AccountScopeHost` + sign-out teardown clear in-memory signer/vault session/relay publishers/sync runtime so Account B cannot inherit Account A's secrets. Legacy unscoped keys migrate only to the remembered owner, otherwise quarantine. Regression suite in `src/lib/account/account-isolation.test.ts`.

## Wave 1 / P0-4 Privacy (2026-12-12)

- Branch `cursor/privacy-p0-4-d2c8`: Consent is asserted **before** `/api/chat` body construction (`prepareChatSendOrThrow` + consent-guarded fetch) so `_core.md` / tool outputs are never attached without an explicit gate pass. Local vault chat threads/messages persist in IndexedDB (`agentmem-chat`, scoped by `userId` + `vaultCacheKey`) with zero hosted `/api/chat/threads|history` writes; hosted APIs reject `vaultMode=local` persistence. Preserves P0-3 `chatInstanceId` remount. **851** tests.

## Wave 1 / P0-2 — Agent audit encryption (2026-12-12)

- Branch `cursor/agent-audit-encryption-0ae6`: agent audit IndexedDB (`agentmem-agent-audit`) no longer stores plaintext Markdown (`previousContent` / `nextContent`). New rows persist `beforeRevisionId` / `afterRevisionId` / `noteId` + non-sensitive metadata; UI/undo resolve through `EncryptedVaultStorage` / revision APIs and fail closed when locked. Legacy rows tolerated without crashing. No Drizzle schema changes.

## Wave 1 / P0-3 Agent routing (2026-12-12)

- Branch `cursor/agent-routing-p0-3-7e89`: AI SDK chat remount on vault/user/thread change via composite `useChat` id + React key; live routing on transport body; abort superseded streams; `/api/chat` rejects mismatched vault/user targets. Tool callbacks stay live across Strict Mode effect replay; execution claims survive thread remounts. Nostr remount tests wait for async signer reload. **830+** tests.

## 0xMem pre-main cleanup PR (2026-12-12)

- Branch `cursor/pre-main-cleanup-ebec`: hosted CAS sealing APIs + `HostedCasVaultStorage`, atomic Postgres CAS with metadata scrub, safe plaintext revision purge (409 when unsealed), relay per-page EOSE/timeout tracking, decrypt-failure cursor clamp + quarantine, envelope v2 everyday writes, SW build artifacts gitignored, test isolation fixes. **808** tests.

## 0xMem pre-main hardening PR B (2026-12-12)

- Branch `cursor/vault-hardening-pr-b-9402` (PR #75): envelope **v2** AEAD with caller note/revision identity checks on decrypt; head **writes** stay v1 until a post-commit revision id exists (restore/revision paths may emit v2). Vault wrap **v2** + unlock upgrade uses matching **active** key-ring entry during pending rotation. Nostr device key generated outside IDB write transactions; `createPersisted` awaits storage before bind. SW precache artifacts excluded from PR diff vs `dev`.

## 0xMem PR 16 (2026-12-11)

- Branch `cursor/pr-16-onboarding-migration-mvp-a134`: onboarding modal + `onboarding-state`, unified Settings nav, `/settings/portability` (ZIP export/import, hosted→local wizard), `WorkspaceStatusChips`, docs `docs/roadmap/16-onboarding-migration-mvp.md`. Final roadmap PR (16/16) after PR 11 #73 on `dev`.

## 0xMem Phase 0 (2026-03-20)

- Documentation-only PR: `docs/roadmap/` (master plan through progress) and `docs/adr/` (001–012) per bot-store master spec; targets evolving AgentMem into local-first 0xMem.
- Baseline on agent VM: `typecheck`/`lint`/`bun test` pass; `bun run build` blocked without valid Clerk publishable key at static prerender.
- **0xMem PR 15** merged to `dev` (`6338a81e`): Drizzle `0005_vault_search_index` + `0006` revisions; IDB v5 upgrade (search/meta + encrypted-index purge); local retrieval index.
- **0xMem PR 08** (`cursor/pr-08-encryption-key-management-c47a`): `0009_user_vault_encryption_settings` (after `0008_user_agent_settings` on merged `dev`); encrypted local search is volatile-only (IDB `search_docs` purged on enable); `EncryptedVaultStorage` validate-then-mutate moves + cross-tab `vault-session-sync` with deduped peer events (no epoch ping-pong). `VaultCryptoEpochGuard` + cloned key rings abort mutations on lock/rotation mid-flight; `vault-volatile-search-sync` invalidates peer search indexes; SWR purge on lock via client-only `register-vault-lock-purge`. `commitInitialWrappedVaultKeyIfAbsent` + `withVaultKeyMutationLock` (Web Locks) for setup/rotation; unlock guards `cryptoEpoch` before session install; `lock` / `lockFromPeerTab` bump epoch when already cleared. Rotation cancel uses `runVaultRotationCancelBarrier` + `revertAllPendingKeyEnvelopes`; `isEncryptionEnabled()` = wrap + preference with re-enable restoring flag. Encrypted move/restore use `moveNoteCas` / `restoreRevisionSnapshotCas` on IndexedDB + in-memory backends with bounded re-seal/retry in the decorator. Hosted `tryEnableAtRestEncryption` upserts+verifies re-enable; peer `unlocked` sync skips lock-epoch remount; local unlock bumps epoch in-process only. **477** unit tests on branch. Crypto/vault tests use `createTestIndexedDbVaultStorage()` for parallel CI isolation.

## Current State

**Pre-main hardening PR A** (`cursor/pre-main-hardening-ade3`): relay pull pagination + cursor/decrypt-failure safety, publish-time `created_at` on outbox, path-collision `accept_remote` fallback copy, Drizzle `meta/0010_snapshot.json`, CI on `dev` + drizzle guard, vault lock-epoch test isolation, empty hosted PUT, SW build write-if-changed.

**0xMem PR 10** (`cursor/pr-10-multi-device-sync-e6d4`): multi-device `runRelaySyncCycle`, IDB **v9** `sync_cursors`, `RelaySyncStatusPanel`, E2E harness `multi-device-sync.e2e.test.ts`. **0xMem PR 09** merged (#70): relay outbox + inbox; IDB v8 `note_heads`.

**Project Status**: ✅ Core architecture implemented — Phases 1-5 complete

The project has been transformed from a minimal Next.js starter into a full Obsidian Memory Agent — a ChatGPT-style chat interface that autonomously builds and maintains an Obsidian-compatible markdown knowledge vault.

## Proposed next initiative — sovereign knowledge workspace (2026-12-04)

The master product and engineering specification is in [docs/roadmap/00-master-plan.md](../../../docs/roadmap/00-master-plan.md) (repository-root path). This is a proposed roadmap, not implemented functionality. Begin with Phase 0 research, architecture and ADRs; preserve the current GizzNote UI and hosted deployment while evaluating local-first storage, Nostr encrypted replication, Chutes/Bittensor inference and local agent tools. Follow the master plan's approval boundaries and acceptance criteria. No implementation or runtime changes are included in this documentation update.

## Recently Completed
- [x] **0xMem PR 07 — Nostr identity & signer integration**: `NostrSigner` contract (memory/local/NIP-07/NIP-46), `NostrIdentityProvider`, optional Clerk link via NIP-98-style kind 27235 challenges, settings UI at `/settings`, additive `nostr_identity_links` table, `nostr-tools` dependency.

- [x] **0xMem PR 03 — Chat, identity & inference abstractions**: `ChatStorage` with `DatabaseChatStorage` / `InMemoryChatStorage` + contract tests; chat API routes use `getChatStorage()`. `IdentityProvider` with `ClerkIdentityProvider` + `getIdentityProvider()`; `requireUserId()` unchanged for routes. `InferenceProvider` registry with OpenRouter default and Chutes stub; `createAgent` uses `getInferenceRegistry()`.
- [x] **0xMem PR 12 — Chutes inference integration (branch `cursor/chutes-inference-integration-5420`)**: `ChutesInferenceProvider` via `@ai-sdk/openai` + `CHUTES_API_KEY`; privacy catalogue; per-user consent in `user_inference_settings`; `/settings/inference` UI; chat gating via `resolveInferenceForUser`.

- [x] **0xMem PR 06 — Stable note IDs & revision history** (merged #66 → `dev`, `3d9ea1a2`): UUID `noteId`, Postgres `0006_note_identity_and_revisions`, local IDB v3+ revisions; PR 15 raises vault IDB to **v4** (`search_docs` + `meta`). `moveNote`, `listRevisions`, `restoreRevision`; graph stable ids; `/api/vault/revisions`.

- [x] **0xMem PR 15 — Intelligent local retrieval** (merged #65 → `dev`, `6338a81e`): `0005_vault_search_index`, indexed/semantic `vaultSearch`, `localEmbeddingsEnabled` on chat transport.

- [x] **0xMem PR 13 — Local agent tool execution** (merged #67 → `dev`): shared `vault-tool-executors`, client-side `onToolCall` in `AgentDock` when vault mode is local; `createAgent` uses client tool definitions; `_core.md` from browser via `localVaultContext`.

- [x] **0xMem PR 14 — Permissions & edit transparency** (`cursor/agent-permissions-pr14-4375`): `src/lib/agent/permissions/*`, approval UI, configurable `_core` disclosure, separate IDB audit DB `agentmem-agent-audit`, migration `0008_user_agent_settings` (journal idx **7** after dev's 0006). Permission-scoped indexed search + live settings + read-scope core gating. PR #69: `agentmemToolOrigin`; scoped list filtering (ancestors + descendant dirs); settings PATCH via `agent-settings-patch.ts` (no Zod default widening); `scope-discovery-matrix.test.ts`.
- [x] **0xMem PR 05 — Offline workspace & Markdown portability** (merged #64): service worker (`public/sw.js`) precaches `/offline` HTML plus build-extracted `/_next/static` chunks (`extract-offline-precache.ts`); offline navigations with `?note=` match the shell via `ignoreSearch`; mobile offline rail via drawer/stacked list; sign-out clears caches and reprecaches shell+chunks; Obsidian ZIP export/import and UI in `VaultModeIndicator`.

- [x] **0xMem PR 04 — Local vault persistence**: `IndexedDbVaultStorage` implements `VaultStorage` with Markdown+YAML canonical blobs in IndexedDB (`src/lib/vault/indexeddb-storage.ts`), shared list-path helpers, and contract tests via `fake-indexeddb`. Client `vault-client` routes list/read/write/search/graph/recent through hosted `/api/vault/*` or local storage based on opt-in `localStorage` mode (`VaultModeProvider`, top-bar indicator, one-way hosted import). Server routes unchanged for default hosted users; `search`/`graph` no longer default-import `getVaultStorage()` so client bundles stay postgres-free.

- [x] **0xMem PR 02 — Vault storage DI**: Split PostgreSQL vault into `DatabaseVaultStorage`, added `InMemoryVaultStorage` and shared `describeVaultStorageContract` suite; consumers (`search`, `graph`, `tools`, API routes, system prompt) depend on `VaultStorage` via `getVaultStorage()`. Fixed silent DB no-ops (`VaultPersistenceUnavailableError`), search regex injection (`countTermOccurrences`), `/api/vault/recent` 503 when DB missing, `force-dynamic` for Clerk build without keys, `bun test` script + CI workflow.

- [x] Fixed PWA/home-screen branding assets so installed mobile app icons no longer fall back to the blurry Vercel mark. Replaced `src/app/favicon.ico` with a branded icon, generated dedicated high-resolution install assets (`192x192`, `512x512`, maskable variants, and `apple-touch-icon`) under `public/icons/`, added an explicit Next.js `manifest.webmanifest` route with `name`/`short_name` set to `GizzNote`, and wired metadata manifest/icon links in the root layout so Android/iOS install surfaces use sharp GizzNote branding (src/app/layout.tsx, src/app/manifest.ts, src/app/favicon.ico, public/icons/*).

- [x] Simplified the note editor chrome to visual-only editing: removed the Surface/Visual-Markdown mode controls and markdown-source editing path from `NoteDocument`, rebuilt `EditorRibbon` into a compact single-row toolbar with grouped controls, and restyled Save/Discard as refined inline shared-button actions. Validated with targeted lint + typecheck and a manual UI walkthrough artifact (`/opt/cursor/artifacts/note_editor_chrome_simplification_demo.mp4`).  

- [x] Polished mobile note reading density for a calmer Kindle-like feel without changing layout/features. Added shared Typeset knobs (`--typeset-mobile-scale`, `--typeset-weight-heading`, `--typeset-weight-strong`) so prose variants can tune phone typography via tokens. Tuned `typeset-note` mobile rhythm/scale/weight in `globals.css`, and refined `NoteDocument` mobile note chrome (card padding, title clamp, metadata rhythm, footer link chip sizing) while preserving desktop breakpoints and structure (src/app/typeset.css, src/app/globals.css, src/components/vault/NoteDocument.tsx).

- [x] Re-laid out GizzNote as a document workspace rather than a chat app with a vault attached. All signed-in routes now live under a `(workspace)` route group wrapped by a persistent three-pane `WorkspaceShell`: a note rail on the left, the document in the middle, and the agent docked on the right, under a slim top bar. Both side panes collapse to off-canvas overlays on narrow viewports and keep their state across navigation. Rebuilt the design tokens around warm paper neutrals, a single low-chroma azure accent, four radii and shallow warm-tinted shadows, with a full dark theme driven by a `data-theme` attribute set before first paint. Typography splits three ways: Inter for chrome, Source Serif 4 for note bodies, Source Code Pro for paths and code. This supersedes the Zapier palette below, which restyled the previous chat-centric layout (src/app/(workspace)/**, src/components/workspace/**, src/app/globals.css, src/app/layout.tsx, docs/design-system.md).

- [x] Made the visual editor round-trip markdown without loss or collateral reflow. `parseMarkdownForEditor` records how the source wrapped each paragraph, quote, list item and table, and `htmlToMarkdown` reuses that wrapping for blocks the writer did not touch, so saving a note produces a diff limited to what actually changed instead of reflowing the whole file. Added hard-wrapped paragraph joining, nested and ordered lists, GFM tables, rules, and fenced-code language preservation, covered by tests that exercise the reverse direction under happy-dom (src/lib/vault/markdown-html.ts, src/lib/vault/markdown-html.test.ts, src/components/vault/NoteDocument.tsx).

- [x] Scaled the connections graph to its pane: spacing derives from the available area and node count, the collision radius reserves each label's width so titles stop overprinting, and the layout settles headlessly before being framed inside the overlaid header and legend (src/components/vault/GraphView.tsx).

- [x] Applied the Sleek UI Zapier design system: cream/light and dark semantic tokens, Inter/JetBrains Mono fonts, compact radii, shared controls, persisted theme toggle (dark by default), currentColor keyboard focus, and reduced-motion support. Adapted orange foregrounds, muted text, destructive colors, legacy surfaces, and graph labels for contrast. Source JSON has no motion or library dependencies.

- [x] Restored the intended shadcn/Typeset document rhythm by removing the explicit `space-y-0` override and adding a Streamdown adapter that lets its injected root spacing utility fall back to Typeset's element-specific block margins; increased chat and note flow presets so paragraphs, headings, lists, tables, and other Markdown sections have a coherent reading cadence (src/components/shared/MarkdownContent.tsx, src/app/globals.css).

- [x] Relaxed the shared Typeset chat and note presets with a larger 16px body size, roomier line-height, and more generous block spacing so Markdown is easier to read across messages and vault notes (src/app/globals.css).

- [x] Upgraded rich Markdown rendering to Streamdown with the official shadcn/typeset stylesheet and tuned chat/note presets; improved GFM tables, lists, code, links, wikilinks, and streaming stability. Activity pills now use the full message width across invisible stream markers, the repeated `0x` agent badge is removed, and the signed-out landing page starts at the top on mobile instead of clipping its brand header (src/app/typeset.css, src/app/globals.css, src/components/shared/MarkdownContent.tsx, src/components/chat/Message.tsx, src/components/chat/ChatInterface.tsx, src/components/vault/NoteViewer.tsx, src/app/page.tsx).

- [x] Renamed the user-facing product to GizzNote, added an Orbit-mark favicon, removed redundant all-caps workspace/chat/file headings, condensed assistant reasoning and tool activity into wrap-friendly non-expandable chips, and fixed user-message markdown to render in white (src/app/layout.tsx, src/app/icon.svg, src/app/page.tsx, src/components/chat/Message.tsx, src/components/chat/ChatInterface.tsx, src/components/chat/ToolCallBadge.tsx, src/components/layout/VaultSidebar.tsx, src/components/shared/MarkdownContent.tsx).

- [x] Completed the shadcn/ui migration across the active product surface: established a restrained warm-neutral/moss token system; added reusable `Badge`, `Input`, and `Skeleton` primitives; and migrated chat, navigation, file creation, vault empty states, note viewing/editing, tool activity, graph chrome, and the signed-out landing page to the shared UI layer. Removed obsolete unused header/sidebar/activity components.

- [x] Removed the Mem0 integration completely: deleted the SDK dependency and lockfile graph, `MEM0_API_KEY`, `/api/memory`, the Mem0 client/injection modules, Mem0-specific types, and post-chat extraction. The agent now uses the user-owned markdown vault as its only memory source through `_core.md` context and the six vault tools (`src/lib/agent/system-prompt.ts`).

- [x] Unified mobile sidebar behavior across Chat/Vault/Graph: vault routes now use the same off-canvas collapsible sidebar pattern as chat (with backdrop + icon-only trigger), and the chat history trigger now shows icon-only (no "History" label) for a consistent compact mobile header control (src/app/vault/layout.tsx, src/components/layout/VaultSidebar.tsx, src/components/chat/ChatInterface.tsx)

- [x] Fixed chat sidebar conversation history scrolling: made the chat history rail a bounded flex column with an internal `overflow-y-auto` list region so long thread lists are scrollable without pushing content off-screen (src/components/chat/ChatInterface.tsx)

- [x] Simplified app chrome for auth-first UX: removed the global top header bar, moved Clerk avatar/sign-in control into the sidebar Workspace card (chat + vault sidebars), and added a signed-out landing page at `/` while keeping the chat workspace for signed-in users (src/app/layout.tsx, src/app/page.tsx, src/components/chat/ChatInterface.tsx, src/components/layout/VaultSidebar.tsx)

- [x] Added Clerk authentication for App Router with keyless-compatible provider wiring, API protection, global auth controls in the existing header, and one-time migration from legacy `local-dev-user` data to the first authenticated user (src/proxy.ts, src/app/layout.tsx, src/components/layout/Header.tsx, src/lib/auth.ts, src/app/api/**/route.ts, src/lib/utils.ts, .env.example)

- [x] Updated chat reasoning UX so reasoning parts are collapsed by default behind a "Show reasoning" disclosure toggle, letting users expand only when needed while keeping normal assistant text bubbles unchanged (src/components/chat/Message.tsx)

- [x] Upgraded vault note editing UX with a WYSIWYG-first flow: edit mode now opens in a visual contentEditable markdown surface (instead of raw frontmatter markdown), includes a Visual/Markdown toggle for fallback precision edits, and preserves frontmatter while saving the edited body back to markdown (src/components/vault/NoteViewer.tsx, src/components/shared/MarkdownContent.tsx)

- [x] Polished vault file-creation control UI: replaced the textual "Create" CTA with a compact plus-icon button, fixed input/button flex sizing, and tightened button padding/fill so it no longer overflows in the filesystem panel (src/components/vault/FileTree.tsx)


- [x] Began shadcn/ui adoption for the chat shell: added `components.json`, introduced reusable `Button`, `Card`, and `Textarea` UI primitives under `src/components/ui`, migrated key chat controls/empty-state/composer to these primitives, and aligned global CSS tokens to shadcn-style theme variables while preserving the existing 0xMem aesthetic.

- [x] Updated vault/graph navigation UX: when Vault or Graph is active, the left rail now swaps chat history for a persistent filesystem sidebar (with tabs + new chat + file tree), and vault routes now use a shared vault layout that keeps this sidebar open across Explorer, Note, and Graph views (src/app/vault/layout.tsx, src/components/layout/VaultSidebar.tsx, src/components/vault/NoteViewer.tsx, src/app/vault/page.tsx)

- [x] Fixed chat viewport jump/overscroll after message updates by changing auto-scroll to target only the internal messages container instead of calling `scrollIntoView` on a sentinel element, preventing the app shell from shifting upward unexpectedly (src/components/chat/ChatInterface.tsx)

- [x] Refined the app's visual design for a calmer premium desktop feel (no behavior changes): refreshed neutral palette/background treatments, introduced a cleaner 0xMem brand presence, and restyled chat shell, thread rail, bubbles, tool badges, and composer controls for improved hierarchy and readability (src/app/globals.css, src/components/chat/ChatInterface.tsx, src/components/chat/Message.tsx, src/components/chat/ToolCallBadge.tsx)

- [x] Moved primary app navigation from the mobile bottom bar into the chat sidebar directly above "New chat," with a compact segmented tab treatment while preserving active-route highlighting and removing the global bottom tabs layout chrome (src/components/layout/BottomTabs.tsx, src/components/chat/ChatInterface.tsx, src/app/layout.tsx)

- [x] Reduced noisy startup logs by making migration/bootstrap initialization run only once per process and logging concise fallback errors; also moved Next.js viewport config from `metadata` to a dedicated `viewport` export to remove deprecation warnings (src/db/index.ts, src/app/layout.tsx)

- [x] Added "Create new file" flow in vault explorer `FileTree`: inline file-path input + Create button, API-backed file creation with default heading content, refresh + auto-navigation to the new note, and inline error/loading states (src/components/vault/FileTree.tsx)

- [x] Fixed vault wikilink navigation resolution so filename-only links (e.g. `[[chiara-marletto]]`) now resolve to their real note paths (e.g. `people/chiara-marletto.md`) in both rendered markdown and link chips; added shared vault link resolution/href utilities and reused them in graph edge building (src/lib/vault/links.ts, src/components/shared/MarkdownContent.tsx, src/components/vault/NoteViewer.tsx, src/lib/vault/graph.ts)

- [x] Added vault note manual editing in `NoteViewer`: Edit/Save/Cancel controls, inline markdown textarea editing, PUT save flow with error handling, and post-save reload to refresh parsed metadata and rendered content (src/components/vault/NoteViewer.tsx)

- [x] Merged note viewer with vault explorer by adding a persistent file-tree side panel in `NoteViewer`, including active-note highlighting and panel layout variants in `FileTree` for easier file switching while reading/editing notes (src/components/vault/NoteViewer.tsx, src/components/vault/FileTree.tsx)

- [x] Added proper markdown rendering in chat and vault note views via a shared `MarkdownContent` renderer (headings, lists, links, code blocks, blockquotes, inline formatting), including wikilink-to-route conversion support for note bodies (src/components/shared/MarkdownContent.tsx, src/components/chat/Message.tsx, src/components/vault/NoteViewer.tsx, src/app/globals.css)

- [x] Styled reasoning parts with a distinct dashed purple treatment and "Reasoning" label so they are visually differentiated from normal text bubbles in chat messages (src/components/chat/Message.tsx)

- [x] Fixed chat history consistency for message UUID updates by snapshotting persisted message signatures, upserting message payloads on conflict, treating `parts` as hydration source-of-truth, and suppressing empty text bubbles while preserving tool parts; added regression coverage for multi-pass tool message updates (src/components/chat/ChatInterface.tsx, src/lib/chat/history-mapping.ts, src/app/api/chat/history/route.ts, src/components/chat/Message.tsx, src/lib/chat/history-mapping.test.ts)

- [x] Fixed thread reload hydration to preserve all persisted message segments (including assistant tool-call parts) by removing user/assistant-only persistence guards and centralizing history mapping/persistence logic with regression tests (src/components/chat/ChatInterface.tsx, src/lib/chat/history-mapping.ts, src/lib/chat/history-mapping.test.ts)

- [x] Persisted full AI SDK message parts (including tool call UI parts) in chat history and restored them on reload so tool badges like "Wrote note" remain visible after returning to a thread (src/components/chat/ChatInterface.tsx, src/app/api/chat/history/route.ts, src/db/schema.ts, src/db/index.ts, src/db/migrations/0002_tool_parts_persistence.sql)

- [x] Made chat history mobile-collapsible: converted thread list into a slide-in sidepanel on small screens with overlay dismissal, dedicated History trigger, and auto-close on thread selection/new thread (src/components/chat/ChatInterface.tsx)

- [x] Added resilient DB schema bootstrap fallback in `getDb()` so tables/indexes are created automatically when Drizzle file-based migrations cannot run in deployed/serverless environments; includes threaded history backfill defaults and vault uniqueness index (src/db/index.ts)

- [x] Fixed async DB typing in chat history/threads API routes by awaiting `getDb()` and updating `ensureThread` to use awaited DB type; resolves Next.js/TypeScript build failure on `db.insert/select/update/delete` calls (src/app/api/chat/history/route.ts, src/app/api/chat/threads/route.ts)
- [x] Implemented end-to-end threaded chat persistence: unified user/thread context, idempotent message UUID history writes, new thread listing API, and chat sidebar thread switching with thread-scoped clear actions (src/app/api/chat/route.ts, src/app/api/chat/history/route.ts, src/app/api/chat/threads/route.ts, src/components/chat/ChatInterface.tsx, src/db/schema.ts)
- [x] Canonicalized vault note paths and write semantics: added `(user_id, path)` uniqueness, atomic upsert writes, `.md` path normalization shared across storage/tools/files API to ensure explorer/search/graph visibility (src/lib/vault/paths.ts, src/lib/vault/storage.ts, src/lib/vault/tools.ts, src/app/api/vault/files/route.ts, src/db/schema.ts)
- [x] Added migration/backfill for threaded chat + message UUIDs and vault path normalization/deduplication with new uniqueness indexes (src/db/migrations/0001_threaded_history_and_vault_upsert.sql)
- [x] Added chat history persistence with PostgreSQL database (src/app/api/chat/history/route.ts, src/db/schema.ts)
- [x] Added .env.example with required environment variables (DATABASE_URL, OPENAI_API_KEY, MEM0_API_KEY)
- [x] Switched from SQLite to PostgreSQL with Railway (drizzle-orm + postgres-js)
- [x] Replaced filesystem-based LocalVaultStorage with database-backed DatabaseVaultStorage (src/lib/vault/storage.ts)
- [x] Hardened `vault_write` tool error handling to return structured `{ success: false, error }` payloads on storage failures instead of throwing (src/lib/vault/tools.ts)
- [x] Updated `ToolCallBadge` to show failure labels (e.g., "Write failed") when tool result indicates `success: false` (src/components/chat/ToolCallBadge.tsx)
- [x] Redesigned the full UI visual language to a restrained premium style using a strict off-white/green palette, refined spacing, subtle borders/shadows, and calmer typography without changing behavior (chat, vault explorer, note viewer, graph, and bottom navigation)
- [x] Installed all dependencies: AI SDK 6, @ai-sdk/openai, @ai-sdk/react, mem0ai, d3, gray-matter, zod, swr, lucide-react, clsx, tailwind-merge
- [x] Created TypeScript types for vault and agent (src/types/)
- [x] Implemented vault storage abstraction with LocalVaultStorage (src/lib/vault/storage.ts)
- [x] Implemented markdown utilities: frontmatter parsing, wikilink extraction, word counting (src/lib/vault/markdown.ts)
- [x] Implemented vault graph builder from wikilinks (src/lib/vault/graph.ts)
- [x] Implemented full-text vault search (src/lib/vault/search.ts)
- [x] Implemented all 6 vault tools: vault_read, vault_write, vault_search, vault_list, vault_link, vault_delete (src/lib/vault/tools.ts)
- [x] Integrated Mem0 for semantic short-term memory (src/lib/memory/mem0.ts)
- [x] Built memory injection system for system prompt enrichment (src/lib/memory/injection.ts)
- [x] Created ToolLoopAgent factory with prepareCall memory injection (src/lib/agent/agent.ts)
- [x] Created API route: /api/chat with createAgentUIStreamResponse (src/app/api/chat/route.ts)
- [x] Created API routes: /api/vault/files, /api/vault/search, /api/vault/graph, /api/memory
- [x] Built chat UI: ChatInterface with useChat, Message with tool call rendering, ToolCallBadge
- [x] Built vault UI: FileTree, NoteViewer with wikilink resolution, GraphView with D3 force simulation
- [x] Built layout: Header with navigation, collapsible Sidebar with VaultActivityFeed
- [x] Created all pages: home (chat), /vault (explorer), /vault/[...path] (note viewer), /vault/graph (D3 graph)
- [x] Created hooks: useVaultFiles, useVaultGraph, useVaultSearch
- [x] TypeScript strict mode: zero errors
- [x] ESLint: zero errors, zero warnings
- [x] Committed and pushed

## Current Structure

| File/Directory | Purpose | Status |
|----------------|---------|--------|
| `src/app/(workspace)/layout.tsx` | Landing for signed-out, three-pane shell for signed-in | ✅ Ready |
| `src/app/(workspace)/page.tsx` | Desk: greeting, quick actions, recently edited notes | ✅ Ready |
| `src/app/layout.tsx` | Root layout: fonts and pre-paint theme script | ✅ Ready |
| `src/app/(workspace)/vault/` | Note document and connections graph | ✅ Ready |
| `src/app/api/chat/` | ToolLoopAgent streaming endpoint | ✅ Ready |
| `src/app/api/vault/` | Vault CRUD + search + graph APIs | ✅ Ready |
| `src/components/workspace/` | WorkspaceShell, TopBar, NoteRail, AgentDock, Desk | ✅ Ready |
| `src/components/chat/` | Message, ToolCallBadge | ✅ Ready |
| `src/components/vault/` | VaultTree, NoteDocument, EditorRibbon, GraphView | ✅ Ready |
| `src/lib/vault/` | Storage, tools, markdown, graph, search | ✅ Ready |
| `src/lib/agent/` | ToolLoopAgent factory + vault-owned system context | ✅ Ready |
| `src/hooks/` | useVaultFiles, useVaultGraph, useVaultSearch | ✅ Ready |
| `src/types/` | Vault and knowledge-graph types | ✅ Ready |

## Architecture Highlights

- **AI SDK 6**: Uses `ToolLoopAgent` with `prepareCall` for vault-owned system context
- **Single-source memory**: PostgreSQL-backed markdown vault, `_core.md`, and explicit vault search/read tools
- **Chat history**: PostgreSQL-persisted conversation history with clear chat option
- **6 vault tools**: read, write, search, list, link, delete — all with zod/v4 schemas
- **D3 force graph**: Interactive visualization of vault wikilink connections
- **UI system**: shadcn-style primitives with Tailwind CSS 4 semantic design tokens
- **Storage**: PostgreSQL via Drizzle ORM and postgres-js

## To Run

1. Copy `.env.example` to `.env.local`
2. Add `DATABASE_URL`, `OPENROUTER_API_KEY`, and Clerk keys
3. `bun install && bun run build && bun start`

## Pending Improvements

- [ ] Add Vercel Blob storage for production vault
- [ ] Add pgvector semantic search
- [x] Add authentication (Clerk)
- [ ] Add rate limiting
- [ ] Deploy to Vercel

## Session History

| Date | Changes |
|------|---------|
| Initial | Template created with base setup |
| 2026-02-25 | Full Obsidian Memory Agent implementation: AI SDK 6 ToolLoopAgent, 6 vault tools, Mem0 memory, chat UI, vault explorer, D3 graph, all API routes. Zero TS errors, zero lint warnings. |

| 2026-02-25 | Improved vault write failure handling: `vault_write` now returns structured error payloads on failure and UI badge now labels failed writes explicitly. |
| 2026-02-25 | Applied comprehensive UI redesign to match a calm, precise, premium aesthetic: updated palette, typography rhythm, spacing, cards, controls, navigation, and graph visual treatment with no functional changes. |
| 2026-03-11 | Fixed build-blocking TypeScript errors in chat API routes by awaiting async `getDb()` in history/threads handlers and correcting `ensureThread` DB type annotation. |
| 2026-03-12 | Added migration fallback schema bootstrap in `src/db/index.ts` to auto-create required tables/indexes/backfills when migration journal execution fails, preventing missing-table issues without manual migrations. |

| 2026-03-12 | Added mobile chat history sidepanel behavior: thread list now collapses into an off-canvas panel with overlay and mobile toggle button. |
| 2026-03-12 | Fixed disappearing tool activity badges after reload by persisting and restoring full message `parts` in chat history storage. |
| 2026-03-12 | Fixed thread reopen regression where tool-call segments disappeared by persisting/hydrating all message roles/types via shared mapping helpers and regression tests. |
| 2026-03-12 | Fixed end-to-end chat history save/load consistency for repeated message UUID updates by using persisted payload signatures + conflict upserts and parts-first hydration/rendering guards. |
| 2026-03-12 | Differentiated reasoning vs normal chat message blocks in `Message` with distinct styling and a dedicated reasoning label. |


| 2026-03-12 | Added shared markdown renderer for chat messages and vault note body content, with wikilink-to-route conversion and markdown-specific styling in global CSS. |
| 2026-03-14 | Added manual vault note editing in `NoteViewer` with Edit/Save/Cancel actions, inline textarea editing, and API-backed save handling. |
| 2026-03-14 | Merged vault explorer into the note view: note pages now show a side-panel file tree with active note highlighting for quick navigation between files. |
| 2026-03-14 | Fixed broken vault note navigation from wikilinks/connections by resolving filename-only wikilinks to canonical markdown paths before building hrefs (e.g. `chiara-marletto` → `people/chiara-marletto.md`), and shared the same resolver with graph construction for consistency. |

| 2026-03-14 | Added vault explorer "Create new file" action with inline path input and API-backed note creation that navigates directly to the new note. |
| 2026-03-14 | Reduced startup log spam: migration fallback now initializes only once per process with concise error logging, and moved viewport metadata into Next.js `viewport` export to remove repeated warnings. |
| 2026-03-14 | Refined chat UI styling to a calmer, premium 0xMem visual direction (desktop-first) with updated shell, thread rail, message bubbles, tool badges, and composer while preserving existing functionality. |
| 2026-03-14 | Relocated app-level navigation tabs from the bottom bar into the chat sidebar above the New chat action, and removed persistent bottom navigation from the root layout. |
| 2026-03-14 | Fixed chat UI vertical jump/overshoot by scoping auto-scroll to the chat message container rather than the page-level scroll context. |
| 2026-03-14 | Updated vault/graph UI shell so Vault and Graph routes use a persistent filesystem sidebar (replacing chat thread list in that context) and keep the sidebar open across explorer, note, and graph views. |
| 2026-03-18 | Changed note editing to a WYSIWYG-first experience: visual editor opens by default, keeps frontmatter out of the editable surface, supports Visual/Markdown mode switching, and serializes visual edits back into markdown on save. |
| 2026-03-18 | Fixed visual editor cursor reset regression in `NoteViewer` by removing reactive `dangerouslySetInnerHTML` re-injection on every keystroke and synchronizing editor HTML through a guarded ref effect, preserving caret position while typing/deleting. |
| 2026-03-18 | Updated chat reasoning blocks to be collapsed by default behind a disclosure toggle ("Show reasoning"/"Hide reasoning"), so chain-of-thought is hidden unless explicitly expanded by the user. |
| 2026-03-18 | Removed the top global header, relocated avatar/auth controls into sidebar Workspace cards, and introduced a signed-out landing page at `/` with sign-in/sign-up CTAs. |
| 2026-03-18 | Fixed chat sidebar thread list scrolling by constraining the rail layout and adding an internal scroll container around conversation items, matching vault sidebar behavior for long lists. |
| 2026-03-18 | Matched mobile sidebar UX across all tabs: Vault/Graph now use an off-canvas collapsible filesystem rail with backdrop + icon trigger like chat, and the chat history trigger is now icon-only. |


| 2026-03-14 | Started shadcn/ui upgrade: configured `components.json`, added shared `Button`/`Card`/`Textarea` primitives, and migrated core chat surface elements to use the new UI layer + theme tokens. |
| 2026-03-14 | Tweaked vault explorer create-file button styling/content: switched to a plus-icon action and corrected sizing/alignment to prevent clipping in the sidebar form. |
| 2026-06-26 | Refreshed 0xMem signed-in workspace branding: semantic green design tokens, premium shell spacing, polished chat/vault sidebars, readable assistant answer surfaces, command-bar composer, and consistent onboarding empty states across Chat, Vault, and Graph. |
| 2026-07-14 | Finished the shadcn/ui migration and visual-system refinement across all active surfaces; removed unused legacy chrome components. Removed Mem0 and made the PostgreSQL-backed markdown vault the sole memory source. Typecheck, lint, and production build pass. |
| 2026-09-21 | Re-laid out the product as a three-pane document workspace (rail, document canvas, agent dock) under a persistent shell, with a new warm-paper token system, serif note typesetting, and a full dark theme. Made the visual editor preserve the source's own line wrapping so saving an unedited note is a no-op diff, and scaled the connections graph to its pane. Typecheck, lint, 21 tests, and the production build pass. |
| 2026-09-24 | Tuned mobile reading typography/chrome for document pages: note prose now uses tokenized mobile scale/weight controls, reduced heading heaviness, denser flow rhythm, and calmer mobile card/title/meta/link-chip sizing while keeping desktop sizing behavior intact. |
| 2026-10-01 | Simplified note editor UX: removed markdown mode/surface toggle from note editing, compacted the ribbon to a single-row toolbar, and redesigned Save/Discard as refined inline actions; lint/typecheck passed and manual walkthrough recorded. |
