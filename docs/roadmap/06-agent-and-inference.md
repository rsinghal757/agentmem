# Agent and inference

## Current agent architecture

- **Server**: `ToolLoopAgent` in `src/lib/agent/agent.ts`.
- **Model**: OpenRouter (`OPENAI_MODEL`, default `minimax/minimax-m2.5`).
- **Tools**: `vault_read|write|search|list|link|delete` — all execute on server against Postgres.
- **Memory policy**: `buildVaultSystemPrompt` injects `_core.md` content into instructions.
- **UI**: `AgentDock` + AI SDK UI streaming via `/api/chat`.

## Target architecture

### Inference provider abstraction (PR 03, 12)

```ts
// Conceptual
interface InferenceProvider {
  id: string;
  streamText(options): AsyncIterableStream;
  listModels(): Promise<ModelInfo[]>;
  capabilities: { tools: boolean; streaming: boolean; privacy: PrivacyClass };
}
```

Implementations:

| Provider | Endpoint | Auth | Notes |
|----------|----------|------|-------|
| OpenRouter | existing | Server env key (hosted); user key (local) | Keep current behaviour in hosted mode |
| Chutes | `https://llm.chutes.ai/v1` | User API key | Models API verified; many models list `tools` |
| Ollama | user-defined | Local | Future |

Registry selects provider per user settings; **no silent fallback** across privacy classes.

### Local tool execution (PR 13)

AI SDK UI supports:

- Server tools with `execute` on server.
- **Client tools** via `onToolCall` + `addToolOutput` in `useChat` (documented at ai-sdk.dev).

**Target private mode**:

1. Tools defined without server `execute` (or stub that rejects).
2. Model streams tool call to browser.
3. Local runtime validates, permissions, executes on IndexedDB adapter.
4. Results returned to continue loop — optionally via local Ollama or still remote model with **redacted** tool outputs.

Server-side tools may remain for **hosted** deployment until deprecated.

### Permissions (PR 14)

Capability matrix per session:

- read_scope: none | folder[] | vault
- write: create | update | delete (each gated)
- publish: always manual
- external_research: off by default

Destructive defaults: confirm via UI (pattern similar to AI SDK tool **approval** for server tools).

### Context disclosure

Replace unconditional `_core.md` injection with:

- User toggle: include core memory / exclude paths / show “notes used this turn”.

Never send: vault key, nsec, raw env secrets.

### Tool reliability benchmark (pre-12 exit)

Synthetic vault fixture measuring: tool selection, write idempotency, wikilink correctness, duplicate note avoidance, step limit, cost. No real user data.

### MCP (post-MVP)

Expose read/search/list with same permission engine; no unauthenticated full vault endpoint.

## Chutes research summary (Phase 0)

- OpenAI-compatible LLM API at `https://llm.chutes.ai/v1`.
- Model discovery: `GET https://llm.chutes.ai/v1/models` (unauthenticated fetch succeeded).
- Fields: `context_length`, `supported_features` (`tools`, `reasoning`, etc.), `confidential_compute`, pricing.
- Agents/docs at chutes.ai cover separate **agent** product; distinguish from simple chat completions integration.

## Open questions

- CORS for browser-direct Chutes calls — need live test from browser origin.
- Whether `ToolLoopAgent` runs client-side in local-only app shell or hybrid API route.
- Embedding provider for semantic search (local vs remote opt-in).