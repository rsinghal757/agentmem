# 0xMem implementation plan (codebase-grounded)

Companion to the canonical product spec in [`00-master-plan.md`](./00-master-plan.md). This document maps **retain / refactor / introduce** to the PR sequence from §9 of that spec, adapted to the audited AgentMem tree (audit: 2026-03-20, `origin/main` after spec commit).

## Guiding constraints

- Markdown vault is canonical; exportable Obsidian-compatible tree.
- Local-first reads/writes/search; sync and inference are optional layers.
- Privacy by default: no plaintext private knowledge on public relays.
- Incremental PRs; hosted Railway deployment must keep working during transition.

## Retain (initially)

| Area | Location | Notes |
|------|----------|--------|
| App shell & workspace UX | `src/components/workspace/*`, `src/app/(workspace)/*` | Desk, rails, AgentDock, graph page |
| Markdown parsing & editor round-trip | `src/lib/vault/markdown*.ts`, `NoteDocument.tsx` | Strong test coverage |
| Wikilinks & graph rendering | `src/lib/vault/links.ts`, `graph.ts`, `GraphView.tsx` | Node IDs today = **path** (migration in PR 06) |
| Agent tool surface | `src/lib/vault/tools.ts` | Same six operations; execution locale moves in PR 13 |
| AI SDK 6 agent loop | `src/lib/agent/agent.ts` | Provider becomes pluggable (PR 03, 12) |
| Drizzle schema & hosted storage | `src/db/schema.ts`, `storage.ts` | One adapter behind `VaultStorage` |
| Clerk hosted auth | `src/lib/auth.ts`, `proxy.ts` | Wrapped by identity abstraction (PR 03, 07) |

## Refactor

| Item | Why | Target PR |
|------|-----|-----------|
| Global `vaultStorage` singleton | Blocks local adapter swap | 02 |
| Chat routes + DB writes | Tight PG coupling | 03 |
| `requireUserId` only | No Nostr/local identity | 03, 07 |
| OpenRouter-only `createAgent` | Chutes / local providers | 03, 12 |
| Path-primary note identity | Stable ID + rename | 06 |
| Server-side vault tool `execute` | Private data leaves trust boundary in local mode | 13 |
| Silent DB no-ops | False success on missing `DATABASE_URL` | 02 (with tests) |
| Full-vault scan search/graph | Performance & regex safety | 02, 15 |
| Legacy user migration heuristic | Wrong-account risk | 02, 07 |

## Introduce

- **Local runtime module** (browser): persistence, outbox, crypto, sync scheduler.
- **Revision DAG** per note (immutable history, merge revisions).
- **Nostr client layer**: signers, NIP-44 payloads, NIP-78 kinds, relay pool.
- **Inference provider registry** with privacy metadata and user consent.
- **Permission engine** for agent tools and context disclosure.
- **Import/export** pipelines (ZIP Markdown + versioned backup).

## PR sequence (dependencies)

| PR | Title | Depends on | Primary deliverable |
|----|--------|------------|---------------------|
| 01 | Research, architecture & ADRs | — | `docs/roadmap/01`–`10`, `docs/adr/`, this file |
| 02 | Storage & domain abstractions | 01 | DI for `VaultStorage`, contract tests, reliability fixes |
| 03 | Chat, identity & inference abstractions | 02 | `ChatStorage`, `IdentityProvider`, `InferenceProvider` |
| 04 | Local vault persistence | 02–03 | IndexedDB adapter (+ indexes) |
| 05 | Offline workspace & Markdown portability | 04 | PWA caching, import/export ZIP |
| 06 | Stable note IDs & revision history | 04 | UUID `noteId`, revision store |
| 07 | Nostr identity & signer integration | 03 | NIP-07 / local key / NIP-46 |
| 08 | Encryption & key management | 07 | Vault key wrap, NIP-44 |
| 09 | Relay communication & outbox | 08 | Publish/subscribe, NIP-42 |
| 10 | Multi-device synchronisation | 09 | E2E two-device harness |
| 11 | Conflict resolution & recovery | 06, 10 | Branch/merge UI, recovery flow |
| 12 | Chutes inference integration | 03 | OpenAI-compatible provider + catalogue |
| 13 | Local agent tool execution | 04, 03 | AI SDK client tools pattern |
| 14 | Permissions & edit transparency | 13 | Approvals, diffs, audit log |
| 15 | Intelligent local retrieval | 04 | Incremental index, optional embeddings |
| 16 | Onboarding, migration & MVP polish | 05, 11, 14 | Hosted export, settings UX |

**Parallelism:** PR **12** can start after **03**; PR **07–11** can run beside **04–06** once abstractions land.

## Phase gates (human approval)

- Production database or Clerk behaviour changes affecting live users.
- Default encryption / key-recovery story shipped to production.
- Disabling or removing hosted-only code paths.
- Any relay or inference path that could expose private note bodies without explicit consent.

## Related docs

- [`01-current-architecture.md`](./01-current-architecture.md) — as-built system
- [`02-target-architecture.md`](./02-target-architecture.md) — five layers and trust boundaries
- [`docs/adr/`](../adr/) — proposed decisions (**Proposed** until reviewed)
- [`10-progress.md`](./10-progress.md) — status and baseline results