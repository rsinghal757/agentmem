# Progress log

Persistent status for 0xMem evolution. Update at end of each work session.

**Last updated**: 2026-03-20 (Phase 0 documentation PR; rebased on `main`)

**Canonical spec:** [`00-master-plan.md`](./00-master-plan.md) (product/engineering master spec on `main`).

**Codebase implementation plan:** [`00b-implementation-plan.md`](./00b-implementation-plan.md) (retain / refactor / introduce + PR mapping).

## Phase summary

| Phase | Status | Notes |
|-------|--------|-------|
| 0 Research & architecture | **In review** | This PR |
| 1 Modular foundations | Planned | PR 02–03 |
| 2 Local-first workspace | Not started | |
| 3 Nostr sync | Not started | |
| 4 Chutes inference | Researching | API catalog verified |
| 5 Local agent | Not started | |
| 6 Product & migration | Not started | |
| 7–8 Post-MVP | Not started | |

## Baseline command results (2026-03-20)

Environment: Cloud agent VM, Bun 1.4.5, `bun install` OK.

| Command | Exit | Output summary |
|---------|------|----------------|
| `bun run typecheck` | 0 | Clean |
| `bun run lint` | 0 | Clean |
| `bun test` | 0 | 21 tests passed (`history-mapping`, `markdown-html`) |
| `bun run build` | 1 | Prerender fails: missing/invalid `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` on `/(workspace)/vault/graph` |

Blocker: production build in CI/agents needs Clerk test keys or code change to avoid Clerk init at SSG (follow-up in PR 02).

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
| CORS on Chutes from browser | Eng | Test in PR 12; local gateway fallback |

## Open questions for Rohit

1. Accept IndexedDB-first vs immediate SQLite WASM investment?
2. Hosted product: coexist indefinitely or sunset timeline?
3. Vault encryption key recovery: recovery phrase vs hardware/export file only?
4. Is automatic legacy `DEFAULT_USER_ID` migration acceptable to disable immediately in production?
5. Confidential inference: show badge only after attestation wire-up — OK?
6. Manent has no SPDX licence — confirm we avoid code reuse (architecture-only reference).

## Next actions

1. Review Phase 0 PR; approve or amend ADRs marked **Proposed**.
2. Start **PR 02**: storage DI, contract tests, fix silent DB failures + search regex escape.
3. Add CI workflow with Clerk test credentials and `bun test` script.

## Open PRs

| Branch | Title | Status |
|--------|-------|--------|
| `cursor/docs-0xmem-phase0-4b0b` | docs: 0xMem Phase 0 research, architecture and ADRs | Pending open |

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