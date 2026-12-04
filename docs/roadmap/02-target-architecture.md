# Target architecture (0xMem)

Five logical layers from the master spec, mapped onto the existing Next.js codebase.

## Layer A — Application interface (retain)

**Keep**: `WorkspaceShell`, vault editor, graph, AgentDock, search UI, landing/onboarding evolution.

**Add**: Sync status, identity/key settings, revision history panel, conflict resolver, provider picker, permission prompts.

**Runs in**: Browser (React client components + optional PWA service worker).

## Layer B — Local application runtime (new, trusted boundary)

Responsibilities move here over time:

| Concern | Module (proposed) |
|---------|-------------------|
| Vault CRUD + revisions | `src/lib/local/vault-store.ts` |
| Chat persistence (local) | `src/lib/local/chat-store.ts` |
| Search index | `src/lib/local/index.ts` |
| Graph cache | Derived from index |
| Outbox + sync scheduler | `src/lib/sync/outbox.ts` |
| Encryption | `src/lib/crypto/vault-key.ts` |
| Agent tool execution (private mode) | `src/lib/agent/local-tools.ts` |
| Permissions | `src/lib/agent/permissions.ts` |

**Trust rule**: Private note plaintext, vault keys, and signer secrets never sent to Layer D unless user policy allows specific excerpts for inference.

**Hosted mode**: Thin server adapters remain for users who opt into cloud vault; same interfaces as Phase 1 abstractions.

## Layer C — Nostr protocol

| Component | NIPs |
|-----------|------|
| Identity & signing | 01, 07, 46 |
| Encryption | 44 |
| App data & revisions | 78 (kind 78), optional 30078 snapshots |
| Relay auth & lists | 42, 65 |
| Deletion | 09 |
| Drafts (optional) | 37 |
| Future public wiki | 23, 54, 19 |

Client library candidate: **nostr-tools** (verify bundle size and NIP-44 support at implementation time).

## Layer D — Inference providers

Registry entry fields (proposed):

- `id`, display name, OpenAI-compatible `baseURL`
- Auth: API key (user-supplied), optional attestation endpoint
- Capabilities from provider metadata: tools, streaming, context length, `confidential_compute` flag
- Privacy class: `local` | `remote-standard` | `remote-attested`

Initial providers: **OpenRouter** (existing), **Chutes** (`https://llm.chutes.ai/v1`, models from `/v1/models` — verified reachable in Phase 0), future Ollama/localhost.

**Browser note**: Direct Chutes calls may be blocked by CORS; ADR 009 covers gateway vs local proxy. No platform API key in frontend.

## Layer E — Optional managed infrastructure

Not required for MVP. May include managed relays, inference billing, hosted sync assist. Must not gate export or offline use.

## Execution modes

```mermaid
flowchart TB
  subgraph browser [Browser - Layer A + B]
    UI[Workspace UI]
    Local[Local runtime]
    UI --> Local
  end
  subgraph nostr [Layer C]
    Relays[Nostr relays]
  end
  subgraph infer [Layer D]
    OR[OpenRouter]
    CH[Chutes]
    OLL[Ollama optional]
  end
  subgraph hosted [Optional hosted]
    PG[(PostgreSQL)]
    API[Next API routes]
  end
  Local -->|encrypted events| Relays
  Local -->|policy-bound context| infer
  UI -->|hosted mode only| API
  API --> PG
```

## Data flow: private edit + sync

1. User edits note in UI.
2. Local runtime appends **revision**, updates materialized Markdown, commits transaction to local store.
3. Outbox enqueues encrypted NIP-78 event(s).
4. Signer (NIP-07/46/local) signs; NIP-44 ciphertext in `content`.
5. Relay pool publishes; ACKs recorded per relay.
6. Remote device subscribes, decrypts, validates, merges via revision DAG.

## Data flow: agent (target)

1. Model (remote or local) requests tool call in stream.
2. **Local** runtime validates tool + args + permissions.
3. Tool runs against local vault adapter; result filtered.
4. Only approved excerpts return to model.
5. Writes create revisions with `source: agent` metadata.

## Non-goals in target (MVP)

CRDT/Yjs real-time co-editing; custom subnet; blockchain storage; mandatory payments.

## Open questions

- Exact split of sync logic in service worker vs main thread (see ADR 003).
- Whether hosted API remains a sync hub or disappears after migration (product decision).