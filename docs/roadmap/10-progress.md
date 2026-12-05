# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-05 (PR 08: crypto epoch guards, cross-tab volatile search invalidation, client-only SWR purge on branch `cursor/pr-08-encryption-key-management-c47a`)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md) (product/engineering master spec on `main`).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md) (retain / refactor / introduce + PR mapping).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **In progress** | PR 02 merged (#59); PR 03 merged to `dev` (#61) |
| 2 Local-first workspace | **In progress** | PR 04 (#60); PR 05 (#64); PR 06 on `dev` — UUID `noteId`, revision store, graph stable ids; local IndexedDB vault behind `NEXT_PUBLIC_ENABLE_LOCAL_VAULT` |
| 3 Nostr sync | **In progress** | PR 07 merged (#63); PR 08 — vault key wrap, at-rest + hosted ciphertext |
| 4 Chutes inference | **In progress** | PR 12 merged (#62); migration `0003_user_inference_settings` |
| 5 Local agent | **In progress** | PR 13 merged (#67) — client-side vault tool execution (`onToolCall`) |
| 6 Product & migration | Not started | |
| 7–8 Post-MVP | Not started | |

## Baseline command results (2026-12-04, PR 08 branch after merge with `dev`)

Environment: Cloud agent VM, Bun 1.4.5, `bun install` OK.

| Command | Exit | Output summary |
|---------|------|----------------|
| `bun run typecheck` | 0 | Clean |
| `bun run lint` | 0 | Clean |
| `bun test` | 0 | **443** tests, **1153** expects, 106 files — crypto epoch race matrix, volatile search mutation sync, cache invalidation sweeps |
| `bun run build` | 0 | Pass |

**Migration ordering on `dev`:** `0004_nostr_identity` (PR 07); **`0006_note_identity_and_revisions`** (PR 06); **`0007_user_vault_encryption_settings`** (PR 08). PR 15 ([#65](https://github.com/rsinghal757/agentmem/pull/65)) reserves **`0005_vault_search_index`** and IndexedDB **v2** (`search_docs`). PR 06 uses IndexedDB **v3** (`revisions` + `noteId` backfill).

No `DATABASE_URL` or `OPENROUTER_API_KEY` required for typecheck/lint/unit tests.

## Decisions recorded (Proposed ADRs)

| ADR | Topic | Status |
|-----|-------|--------|
| 001 | Web/PWA first, Tauri later | Proposed |
| 002 | Markdown + YAML canonical | Proposed |
| 003 | IndexedDB first persistence | Proposed |
| 004 | UUID stable note IDs | **Implemented (PR 06 on dev)** |
| 005 | Nostr signers + separate vault key | **Partial (PR 07 on dev)** |
| 006 | Encryption & recovery | **In progress (PR 08)** |
| 007 | NIP-78 event wire format | Proposed |
| 008 | Revision DAG conflicts | **Partial (linear chain + restore in PR 06)** |
| 009 | Inference provider registry | Proposed |
| 010 | Client-side agent tools (private mode) | **Partial (PR 13 on dev)** |
| 011 | Legacy hosted migration | Proposed |
| 012 | Public knowledge interop (Phase 7) | Proposed |

## Blockers

| Item | Owner | Mitigation |
|------|-------|------------|
| Clerk keys for `next build` | Eng | GH secrets or dynamic rendering |
| Encryption design review | Rohit | Before PR 08 merge to `main` (implementation on `dev`) |
| CORS on Chutes from browser | Eng | Hosted mode uses server route; local gateway fallback if needed |

## Open questions for Rohit

1. Accept IndexedDB-first vs immediate SQLite WASM investment?
2. Hosted product: coexist indefinitely or sunset timeline?
3. Vault encryption key recovery: recovery phrase vs hardware/export file only?
4. Is automatic legacy `DEFAULT_USER_ID` migration acceptable to disable immediately in production?
5. Confidential inference: show badge only after attestation wire-up — OK?
6. Manent has no SPDX licence — confirm we avoid code reuse (architecture-only reference).

## Next actions

1. Land **PR 08** on `dev`: encryption & key management (`docs/roadmap/08-encryption-key-management.md`).
2. Land **PR 15** (#65) — coordinate IndexedDB v2→v3 with PR 06 upgrade helpers.
3. Continue PR 09 / 14 per `00b-implementation-plan.md`.

## Open PRs

| Branch | Title | Status |
|--------|-------|--------|
| `cursor/pr-08-encryption-key-management-c47a` | 0xMem PR 08: Encryption & key management | Open → `dev` |
| `cursor/intelligent-local-retrieval-f8a5` | 0xMem PR 15: Intelligent local retrieval (#65) | Open → `dev` |

## Research notes (verified / unverified)

| Item | Status |
|------|--------|
| Chutes `GET /v1/models` | Verified reachable |
| NIP-78 draft text | Read from nips/master |
| AI SDK client tools (`onToolCall`) | **Verified in PR 13** |
| nostr-tools NIP-44 completeness | **Verified in PR 07** — contract tests use `nostr-tools/nip44` v2 round-trip |
| Blossom integration | **Unverified** |
| Yjs need | Deferred unless collaborative editing required |
| Browser Chutes CORS | **Unverified** |