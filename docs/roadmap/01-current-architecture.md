# Current architecture (AgentMem)

Audit of the repository default branch. Treat `.kilocode/rules/memory-bank/architecture.md` as partially stale (still describes a generic template tree).

## Stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 16 App Router, React 19, TypeScript 5.9 |
| Styling | Tailwind CSS 4 |
| Auth | Clerk (`@clerk/nextjs`); API routes protected in `src/proxy.ts` |
| Database | PostgreSQL via `postgres` + Drizzle ORM |
| AI | Vercel AI SDK 6 (`ToolLoopAgent`), OpenRouter provider |
| Deploy | Railway (`railway.toml`: `bun install` + `bun run build`) |
| Package manager | Bun (`bun.lock`) |

## Runtime shape

```
Browser (client components)
  → SWR hooks → /api/vault/* , /api/chat/*
Server (route handlers)
  → requireUserId() [Clerk + optional legacy migration]
  → vaultStorage (Postgres) | createAgent (OpenRouter, server tools)
```

Workspace routes live under `src/app/(workspace)/` with a persistent `WorkspaceShell` (note rail + agent dock). Signed-out users see `Landing`.

## Domain model (today)

### Vault

- **Canonical content**: Markdown string in `vault_notes.content`.
- **Identity**: Composite unique `(userId, path)`; serial `id` exists but is not used in graph or wikilink resolution.
- **Derived fields** (`title`, `tags`, `noteType`, `wikilinks`, `wordCount`) are stored in columns but not consistently updated on every write path (tools write content; API routes may parse separately).
- **Interface**: `VaultStorage` in `src/types/vault.ts` — `read`, `write`, `delete`, `list`, `exists`.
- **Implementation**: `DatabaseVaultStorage` in `src/lib/vault/storage.ts`, exported as singleton `vaultStorage`.

**Coupling**: `tools.ts`, `search.ts`, `graph.ts`, and API routes import the singleton directly.

### Chat

- Tables: `chat_threads`, `chat_messages` with JSON `parts` for AI SDK UI message segments.
- Streaming: `POST /api/chat` → `createAgentUIStreamResponse`.
- Persistence: `/api/chat/history` and `/api/chat/threads` (not fully traced in Phase 0; PG-backed).
- Mapping tests: `src/lib/chat/history-mapping.test.ts`.

### Agent

- `createAgent(userId)` binds OpenRouter model + `createVaultTools(userId)` with **server-side** `execute` functions hitting Postgres.
- System prompt loads `_core.md` via `buildVaultSystemPrompt` (unconditional memory injection).
- Step cap: `MAX_VAULT_STEPS` env (default 15).

## API surface (vault)

| Route | Role |
|-------|------|
| `/api/vault/files` | List / CRUD notes |
| `/api/vault/search` | Keyword search |
| `/api/vault/graph` | Graph JSON |
| `/api/vault/recent` | Recent notes |

All require Clerk session.

## Known reliability / security issues (observed in code)

1. **Silent failure**: If `DATABASE_URL` is unset, `getDb()` returns null and `write`/`delete` return without error; `read` returns null.
2. **O(n) search**: `vaultSearch` lists all `.md` files and reads each; semantic mode is a stub.
3. **Regex injection**: `fulltextSearch` builds `new RegExp(term, "g")` from user query tokens without escaping.
4. **Graph cost**: `buildVaultGraph` reads and parses every note on each request.
5. **Concurrency**: Upsert by path only; no revision tracking; last writer wins.
6. **Legacy migration**: First Clerk user with empty data absorbs `DEFAULT_USER_ID` (`local-dev-user`) vault and chats in a transaction — risky on shared dev DBs.
7. **Trust boundary**: Vault plaintext is available on the server for all tool calls and prompts.

## Test & quality infra

- `bun run typecheck` → `tsc --noEmit`
- `bun run lint` → `eslint`
- `bun test` → 2 files, 21 tests (happy-dom for markdown-html)
- No `test` script in `package.json` (implicit bun runner)
- No CI workflow files in repo root (verify in PR 02)

## Configuration

`.env.example`: `DATABASE_URL`, `OPENROUTER_API_KEY`, optional Clerk keys. No Nostr or Chutes variables yet.

## Deployment assumptions

- Build expects valid Clerk publishable key at **static prerender** time for workspace pages (see `10-progress.md` baseline).
- PostgreSQL available at runtime for vault/chat.

## Gap vs target (summary)

| Capability | Current |
|------------|---------|
| Local offline vault | No |
| Stable note ID / revisions | No |
| Nostr sync / encryption | No |
| Provider choice | OpenRouter only |
| Local agent tools | No (server executes) |
| Obsidian ZIP import/export | No |