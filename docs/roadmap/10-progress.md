# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-12-05 (PR 09 relay/outbox on branch `cursor/pr-09-relay-communication-outbox-e9e1`, stacked on PR 08 #68)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md) (product/engineering master spec on `main`).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md) (retain / refactor / introduce + PR mapping).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **Done** | Merged #58 |
| 1 Modular foundations | **In progress** | PR 02 merged (#59); PR 03 merged to `dev` (#61) |
| 2 Local-first workspace | **In progress** | PR 04 (#60); PR 05 (#64); PR 06 on `dev` — UUID `noteId`, revision store, graph stable ids; local IndexedDB vault behind `NEXT_PUBLIC_ENABLE_LOCAL_VAULT` |
| 3 Nostr sync | **In progress** | PR 07 merged (#63); PR 08 #68 encryption; **PR 09 #TBD** relay outbox + NIP-42 publish/subscribe |
| 4 Chutes inference | **In progress** | PR 12 merged (#62); migration `0003_user_inference_settings` |
| 5 Local agent | **In progress** | PR 13 merged (#67) — client-side vault tool execution (`onToolCall`) |
| 6 Product & migration | Not started | |
| 7–8 Post-MVP | Not started | |

## Baseline command results (2026-12-05, PR 09 branch stacked on PR 08 / `dev`)

Environment: Cloud agent VM, Bun 1.4.5, `bun install` OK.

| Command | Exit | Output summary |
|---------|------|----------------|
| `bun run typecheck` | 0 | Clean |
| `bun run lint` | 0 | Clean |
| `bun test` | 0 | **425 pass**, 0 fail (103 files) |
| `bun run build` | 0 | Pass |

**Migration ordering on `dev` + open PRs:** `0007_user_vault_encryption_settings` (PR 08); PR 14 (#69) reserves **`0008`**; **PR 09 adds `0009_user_nostr_relay_settings`** (relay URLs + sync flag, no secrets). IndexedDB **v5** (PR 08 encryption search purge); **PR 09 → v6** (`sync_outbox`, `sync_published`).

No `DATABASE_URL` or `OPENROUTER_API_KEY` required for typecheck/lint/unit tests.

## Decisions recorded (Proposed ADRs)

| ADR | Topic | Status |
|-----|-------|--------|
| 001 | Web/PWA first, Tauri later | Proposed |
| 002 | Markdown + YAML canonical | Proposed |
| 003 | IndexedDB first persistence | Proposed |
| 004 | UUID stable note IDs | **Implemented (PR 06 on dev)** |
| 005 | Nostr signers + separate vault key | **Partial (PR 07 on dev)** |
| 006 | Encryption & recovery | **In progress (PR 08 #68)** |
| 007 | NIP-78 event wire format | **Partial (PR 09 kind 78 + NIP-44 payloads)** |
| 008 | Revision DAG conflicts | **Partial (linear chain + restore in PR 06)** |
| 009 | Inference provider registry | Proposed |
| 010 | Client-side agent tools (private mode) | **Partial (PR 13 on dev)** |
| 011 | Legacy hosted migration | Proposed |
| 012 | Public knowledge interop (Phase 7) | Proposed |

## Blockers

| Item | Owner | Mitigation |
|------|-------|------------|
| Clerk keys for `next build` | Eng | GH secrets or dynamic rendering |
| Encryption design review | Rohit | Before PR 08 merge to `main` |
| CORS on Chutes from browser | Eng | Hosted mode uses server route; local gateway fallback if needed |

## Open questions for Rohit

1. Accept IndexedDB-first vs immediate SQLite WASM investment?
2. Hosted product: coexist indefinitely or sunset timeline?
3. Vault encryption key recovery: recovery phrase vs hardware/export file only?
4. Is automatic legacy `DEFAULT_USER_ID` migration acceptable to disable immediately in production?
5. Confidential inference: show badge only after attestation wire-up — OK?
6. Manent has no SPDX licence — confirm we avoid code reuse (architecture-only reference).

## Next actions

1. Land **PR 08** on `dev` (#68).
2. Review **PR 09** draft (relay/outbox) after #68 merges.
3. Continue PR 14 (#69) permissions without overlapping relay scope.

## Open PRs

| Branch | Title | Status |
|--------|-------|--------|
| `cursor/pr-08-encryption-key-management-c47a` | 0xMem PR 08: Encryption & key management (#68) | Open → `dev` |
| `cursor/pr-09-relay-communication-outbox-e9e1` | 0xMem PR 09: Relay communication & outbox | Draft → `dev` (stacked on #68) |
| `cursor/intelligent-local-retrieval-f8a5` | 0xMem PR 15: Intelligent local retrieval (#65) | Open → `dev` |
| `cursor/pr-14-permissions-…` (#69) | 0xMem PR 14: Permissions | Open → `dev` |

## Research notes (verified / unverified)

| Item | Status |
|------|--------|
| Chutes `GET /v1/models` | Verified reachable |
| NIP-78 draft text | Read from nips/master |
| AI SDK client tools (`onToolCall`) | **Verified in PR 13** |
| nostr-tools NIP-44 completeness | **Verified in PR 07** |
| Mock relay + NIP-42 in CI | **Verified in PR 09** (`MockNostrRelay`) |
| Docker strfry live relay | Documented in `09-relay-communication-outbox.md`; not in CI |
| Blossom integration | **Unverified** |
| Yjs need | Deferred unless collaborative editing required |
| Browser Chutes CORS | **Unverified** |