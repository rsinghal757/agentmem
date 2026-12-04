# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-04 (PR 15 intelligent local retrieval in progress on `cursor/intelligent-local-retrieval-f8a5` → `dev`)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md) (product/engineering master spec on `main`).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md) (retain / refactor / introduce + PR mapping).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **In progress** | PR 02 merged (#59); PR 03 merged to `dev` (#61) |
| 2 Local-first workspace | **In progress** | PR 04 merged (#60); PR 05 merged (#64); **PR 15** incremental search index + local embeddings |
| 3 Nostr sync | Not started | PR 07 in separate review (`0004_nostr_identity` reserved) |
| 4 Chutes inference | **Done on dev** | PR 12 merged (#62) |
| 5 Local agent | Not started | |
| 6 Product & migration | Not started | |
| 7–8 Post-MVP | Not started | |

## Baseline command results (2026-12-04)

Environment: Cloud agent VM, Bun 1.4.5, `bun install` OK.

| Command | Exit | Output summary |
|---------|------|----------------|
| `bun run typecheck` | 0 | Clean |
| `bun run lint` | 0 | Clean (post PR 15) |
| `bun test` | 0 | **173** tests, 0 fail (40 files) |
| `bun run build` | 0 | Clean (post PR 15) |

Build without Clerk keys was fixed in PR #59; CI supplies test keys via workflow.

No `DATABASE_URL` or `OPENROUTER_API_KEY` required for typecheck/lint/unit tests.

## Decisions recorded (Proposed ADRs)

| ADR | Topic | Status |
|-----|-------|--------|
| 001 | Web/PWA first, Tauri later | Proposed |
| 002 | Markdown + YAML canonical | Proposed |
| 003 | IndexedDB first persistence | Proposed |
| 004 | UUID stable note IDs | Proposed |
| 005 | Nostr signers + separate vault key | Proposed |
| 006 | Encryption & recovery | Proposed |
| 007 | NIP-78 event wire format | Proposed |
| 008 | Revision DAG conflicts | Proposed |
| 009 | Inference provider registry | Proposed |
| 010 | Client-side agent tools (private mode) | Proposed |
| 011 | Legacy hosted migration | Proposed |
| 012 | Public knowledge interop (Phase 7) | Proposed |

## Blockers

| Item | Owner | Mitigation |
|------|-------|------------|
| Clerk keys for `next build` | Eng | GH secrets or dynamic rendering |
| Encryption design review | Rohit | Before PR 08 merge |
| CORS on Chutes from browser | Eng | Hosted mode uses server route; local gateway fallback if needed |

## Open questions for Rohit

1. Accept IndexedDB-first vs immediate SQLite WASM investment?
2. Hosted product: coexist indefinitely or sunset timeline?
3. Vault encryption key recovery: recovery phrase vs hardware/export file only?
4. Is automatic legacy `DEFAULT_USER_ID` migration acceptable to disable immediately in production?
5. Confidential inference: show badge only after attestation wire-up — OK?
6. Manent has no SPDX licence — confirm we avoid code reuse (architecture-only reference).
7. Enable hosted `embedding_json` by default or keep local-only until user setting in DB?

## Next actions

1. Review **PR 15** on `dev`: incremental index, hybrid retrieval, migration `0005_vault_search_index`.
2. Land PR 06 stable note IDs when ready.
3. Continue PR 07+ Nostr track separately.

## Open PRs

| Branch | Title | Status |
|--------|-------|--------|
| `cursor/intelligent-local-retrieval-f8a5` | 0xMem PR 15: Intelligent local retrieval | Open → `dev` |

## Research notes (verified / unverified)

| Item | Status |
|------|--------|
| Chutes `GET /v1/models` | Verified reachable |
| NIP-78 draft text | Read from nips/master |
| AI SDK client tools (`onToolCall`) | Documented |
| nostr-tools NIP-44 completeness | **Unverified** — audit in PR 07 |
| Blossom integration | **Unverified** |
| Yjs need | Deferred unless collaborative editing required |
| Browser Chutes CORS | **Unverified** |
| Local feature-hash embeddings quality | Baseline harness in PR 15; not production-tuned |