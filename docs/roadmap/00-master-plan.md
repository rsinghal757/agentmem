# 0xMem: Sovereign Knowledge Workspace
## Master Product and Engineering Specification — v0.1

> Planning document for AgentMem (currently branded GizzNote in the UI). 0xMem is the working title of this roadmap, not an instruction to rebrand the existing application.

### 1. Your mission

You are the lead engineering agent responsible for evolving AgentMem (0xMem) into an open, local-first, decentralised, AI-native personal knowledge workspace.

Repository: https://github.com/rsinghal757/agentmem

Visual roadmap: https://www.tldraw.com/f/WeAvLgQ5ipF60gY2YYPeT

Your objective is to take this project from its current implementation to a functional product that combines:

- Obsidian-compatible personal knowledge management.
- AI-native knowledge creation, organisation and retrieval.
- Local-first data ownership.
- Nostr-based identity and encrypted synchronisation.
- Bittensor-powered intelligence through Chutes and potentially other services.
- Open interoperability with other applications and AI agents.

You may use Cursor background agents or other available engineering tools to delegate implementation tasks. You remain responsible for architecture, integration, code quality, security and reviewing the resulting work.

Treat this as a long-running engineering objective, not a one-shot coding task.

---

## 2. Product vision

**Your knowledge. Your keys. Your intelligence.**

0xMem should be a personal knowledge workspace in which users can think, research, write, converse with AI agents and progressively develop an interconnected body of knowledge that they genuinely own.

It should combine the strengths of:

- Obsidian: portable Markdown and interconnected notes.
- ChatGPT: conversational intelligence.
- Nostr: independently controlled identity and communication infrastructure.
- Bittensor: access to distributed AI services.
- Local-first software: offline functionality and ownership of data.

The application should be useful even if the company or individual maintaining 0xMem ceases to exist.

Users should be able to access their notes without our servers, migrate their knowledge to another application, change inference providers and choose their own relays.

Decentralisation is an architectural property, not the primary user interface.

The user should experience a great knowledge workspace, not a cryptocurrency application.

---

## 3. Existing repository

Do not start from scratch.

Begin by inspecting the latest default branch and determining the actual state of the application. The initial review was performed against commit `6abdbd90b32b2ad56ca8ce76a70deb64fb4bde97`, but the repository may have evolved.

The existing application includes:

- Next.js 16.
- React 19.
- TypeScript.
- Tailwind CSS 4.
- Vercel AI SDK 6.
- OpenRouter inference.
- Clerk authentication.
- PostgreSQL and Drizzle ORM.
- Persistent threaded chat.
- Markdown-based notes.
- YAML frontmatter.
- Wikilinks.
- Knowledge graph visualisation using D3.
- A visual note editor.
- A vault-aware conversational agent.
- Responsive workspace navigation.

The following files are particularly relevant:

| File | Responsibility |
|---|---|
| `src/types/vault.ts` | Vault storage interface and domain types |
| `src/lib/vault/storage.ts` | PostgreSQL-backed vault storage |
| `src/lib/vault/tools.ts` | Agent-facing vault operations |
| `src/lib/vault/search.ts` | Knowledge retrieval |
| `src/lib/vault/graph.ts` | Knowledge graph construction |
| `src/lib/vault/markdown.ts` | Markdown parsing and metadata |
| `src/lib/agent/agent.ts` | Agent orchestration and inference |
| `src/lib/agent/system-prompt.ts` | Memory and knowledge curation policy |
| `src/lib/auth.ts` | Authentication and legacy user migration |
| `src/db/schema.ts` | Persistent database schema |
| `src/components/workspace/AgentDock.tsx` | Agent conversation interface |
| `src/app/api/vault/` | Vault API routes |
| `src/app/api/chat/` | Conversation and history APIs |
| `.kilocode/rules/memory-bank/` | Existing project documentation |
| `AGENTS.md` | Repository-specific engineering instructions |

Inspect all relevant files and instructions before making architectural decisions.

Do not assume the existing implementation or documentation is entirely correct.

---

## 4. Foundational product principles

These principles are non-negotiable.

### 4.1 Knowledge ownership

Markdown is the canonical representation of human-readable knowledge.

The system must not depend on a proprietary external memory database.

Users must be able to export their entire vault into ordinary Markdown files, preserving directory structure, frontmatter and wikilinks.

### 4.2 Local-first

Reading, writing, searching and navigating existing knowledge must work without an internet connection.

Network synchronisation must not be required for local writes.

Remote AI inference naturally requires connectivity. Local inference may eventually remove that dependency.

### 4.3 Provider independence

Nostr and Bittensor should be integrated without creating unnecessary dependencies between them.

Users must retain the ability to choose alternative inference providers.

The knowledge vault must remain functional without an inference provider.

### 4.4 Privacy by default

Notes, chats, identities, relationships, file paths and knowledge graphs are private by default.

Publishing must be explicit.

Private vault contents must never be uploaded to public relays in plaintext.

Users should understand what information is sent to an AI provider.

### 4.5 Transparent agent memory

The Markdown vault is the agent's durable knowledge system.

Users should be able to inspect, edit, correct, export and delete its memories.

Agent-generated knowledge must not be treated as automatically true.

### 4.6 Incremental engineering

Preserve the existing application wherever reasonable.

Avoid large-scale rewrites.

Maintain a working hosted deployment throughout the migration.

Prefer small, cohesive, independently testable changes.

---

## 5. Target architecture

The eventual system should have five logical layers.

### Layer A — Application interface

Reuse the existing React and Next.js workspace wherever practical.

Responsibilities:

- Markdown editor.
- Vault explorer.
- Knowledge graph.
- Agent conversations.
- Search.
- Sync status.
- Settings.
- Identity and key management interfaces.
- Revision history.
- Public knowledge discovery.

### Layer B — Local application runtime

Responsibilities:

- Local vault persistence.
- Local chat persistence.
- Markdown parsing.
- Search and indexing.
- Graph generation.
- Revision management.
- Agent tool execution.
- Encryption and decryption.
- User permissions.
- Synchronisation scheduling.

This is the trusted application boundary.

### Layer C — Nostr protocol

Responsibilities:

- User-controlled identity.
- Event signing.
- Encrypted knowledge replication.
- Relay selection.
- Device synchronisation.
- Optional public note publishing.
- Future cross-user knowledge references.

### Layer D — Inference providers

Responsibilities:

- LLM inference.
- Streaming.
- Tool calling.
- Optional embeddings.
- Future research services.

Chutes should be the first Bittensor-powered integration.

OpenRouter should remain available.

Local inference and other OpenAI-compatible providers should be possible through the same abstraction.

### Layer E — Optional managed infrastructure

The project may eventually operate:

- Managed Nostr relays.
- Inference gateways.
- Usage accounting.
- Billing.
- Hosted application distribution.
- Optional agent scheduling.

These services must not become prerequisites for accessing existing user knowledge.

---

# 6. Execution roadmap

## Phase 0 — Research and architecture

Complete this phase before substantial implementation.

### Tasks

1. Audit the latest repository.
2. Run the existing application and establish a baseline where the environment permits.
3. Run linting, type checking, existing tests and the production build.
4. Document current dependencies and architectural coupling.
5. Identify code that can be reused unchanged.
6. Research all relevant protocol specifications.
7. Compare browser-local storage options.
8. Investigate local agent execution using the installed AI SDK version.
9. Investigate Chutes authentication, streaming, tool calling and privacy guarantees.
10. Develop the initial threat model.
11. Define the data model and synchronisation protocol.
12. Create a migration and rollback strategy.

### Documentation deliverables

Create or maintain the following documents under `docs/roadmap/`, adapting the structure if equivalent documentation already exists:

- `00-master-plan.md` (this document)
- `01-current-architecture.md`
- `02-target-architecture.md`
- `03-local-storage.md`
- `04-nostr-protocol.md`
- `05-security-and-threat-model.md`
- `06-agent-and-inference.md`
- `07-migration.md`
- `08-testing-strategy.md`
- `09-product-requirements.md`
- `10-progress.md`

Maintain architecture decision records under `docs/adr/`.

Each ADR should contain:

- Problem.
- Context.
- Considered alternatives.
- Chosen approach.
- Reasoning.
- Trade-offs.
- Security implications.
- Reversibility.
- Status.

At minimum, create ADRs for:

1. Web/PWA versus desktop runtime.
2. Canonical knowledge format.
3. Local persistence technology.
4. Stable document identifiers.
5. Identity and signer architecture.
6. Encryption and key recovery.
7. Nostr event format.
8. Revision and conflict resolution.
9. Inference provider architecture.
10. Agent execution and context permissions.
11. Legacy data migration.
12. Public knowledge interoperability.

### Exit criteria

- Current architecture is understood.
- Baseline test results are documented.
- Target architecture and trust boundaries are explicit.
- Major technical uncertainties are identified.
- Dependencies and licences are reviewed.
- No implementation relies on an unverified protocol assumption.

Open a documentation-only PR for Phase 0.

Do not wait indefinitely for feedback. Subsequent reversible implementation work may proceed on feature branches according to the proposed decisions. However, production migrations, irreversible changes and the release of security-sensitive features require explicit human approval.

---

## Phase 1 — Modular foundations

### Objective

Decouple the application from its existing mandatory dependence on PostgreSQL, Clerk and OpenRouter without breaking the hosted product.

### 1.1 Vault abstraction

The existing `VaultStorage` interface is a useful starting point.

Refactor storage consumers to receive their storage dependency explicitly rather than import a globally instantiated database storage implementation.

Preserve existing capabilities:

- Read.
- Write.
- Delete.
- List.
- Exists.
- Search.
- Link.
- Metadata extraction.

Introduce revision-aware operations as necessary.

Avoid unnecessarily complex abstractions. Prefer TypeScript interfaces with small, testable implementations.

Provide a shared contract test suite that every storage implementation must pass.

### 1.2 Chat persistence

Separate conversation persistence from the existing PostgreSQL-specific API implementation.

Define a chat storage abstraction supporting:

- Threads.
- Messages.
- Message parts.
- Tool calls.
- Tool outputs.
- Conversation ordering.
- Deletion.
- Export and import.

Preserve compatibility with the installed AI SDK's message format.

### 1.3 Identity abstraction

Separate domain identity from Clerk session identity.

Design an identity provider abstraction capable of representing:

- Existing Clerk-authenticated users.
- Local-only users.
- Nostr public-key identities.

Do not remove Clerk yet.

Do not allow unauthenticated requests to access legacy hosted accounts.

### 1.4 Inference abstraction

Introduce a provider registry or equivalent model adapter.

Support configuration for:

- Provider.
- Model.
- API endpoint.
- Authentication method.
- Streaming capabilities.
- Tool calling.
- Context limits.
- Estimated costs.
- Privacy capabilities.

Do not hardcode model capabilities or prices when provider metadata is available.

Preserve existing OpenRouter behaviour.

### 1.5 Correct existing reliability problems

Investigate and address:

- Storage methods silently succeeding when persistence is unavailable.
- Search scanning and reading every note.
- Unescaped user input in regular expressions.
- Graph generation repeatedly parsing the entire vault.
- Unbounded agent tool inputs.
- Concurrent writes overwriting content.
- Agent deletion without sufficient safeguards.
- Legacy user migration potentially assigning unowned data to an incorrect account.
- Missing or incomplete error handling.

Scope each correction carefully and add regression tests.

### Exit criteria

The existing hosted application behaves as before, but storage, chat persistence, identity and inference are independently replaceable.

---

## Phase 2 — Local-first knowledge workspace

### Objective

Make 0xMem usable without a hosted database or mandatory authentication.

### 2.1 Runtime strategy

Preferred initial strategy: preserve the current web interface and investigate a local-first PWA.

Evaluate:

- IndexedDB.
- SQLite WASM with OPFS.
- Browser File System Access API.
- Tauri as a potential desktop distribution.

Choose the simplest storage strategy that satisfies reliability, performance and compatibility requirements.

IndexedDB is a reasonable initial candidate, not a predetermined decision.

Document browser-specific storage limits and eviction behaviour.

Request persistent storage where supported, but do not assume it is guaranteed.

### 2.2 Local storage

Implement a local vault storage adapter.

The local implementation must support:

- Note creation.
- Note editing.
- Note deletion.
- Directory organisation.
- Markdown frontmatter.
- Stable identifiers.
- Revision history.
- Transactional writes.
- Search.
- Backlinks.
- Knowledge graphs.

Network access must not be required.

Support a local chat storage adapter as well.

### 2.3 Stable note identity

Every note must have an immutable identifier independent of its title or path.

A conceptual note model:

- `id`
- `vaultId`
- `path`
- `markdown`
- `createdAt`
- `updatedAt`
- `currentRevisionId`
- `schemaVersion`

Treat parsed metadata, embeddings and graph edges as derived data.

Do not maintain contradictory sources of truth for note content.

Document how renaming, moving and deleting notes affects wikilinks and references.

### 2.4 Revision history

Every meaningful edit should produce a revision.

A conceptual revision model:

- `revisionId`
- `noteId`
- `parentRevisionIds`
- `operation`
- `markdown`
- `path`
- `timestamp`
- `schemaVersion`

The operation should distinguish creation, update and deletion.

Preserve revisions for agent-generated edits.

Provide an undo or restore mechanism.

Do not use timestamps alone to establish causal ordering.

### 2.5 Markdown portability

Implement:

- Markdown file import.
- Folder or archive import.
- Vault export as a ZIP containing Markdown files.
- Preservation of frontmatter.
- Preservation of directory paths.
- Preservation of wikilinks.
- Duplicate and conflict handling.
- Import validation.

Protect against path traversal and unsafe archive extraction.

Full-vault export should work without an internet connection.

Provide a separate versioned backup format for restoring revisions and application-specific state.

### 2.6 Local indexing

Implement incremental local indexing for:

- Note titles.
- Tags.
- Full-text content.
- Wikilinks.
- Backlinks.
- Note types.

Begin with reliable full-text retrieval.

Semantic search should be implemented only after establishing a useful retrieval benchmark.

If persistent indexes contain private information, they must receive the same protection as the underlying notes.

### 2.7 Offline application behaviour

Implement offline-ready application navigation and asset caching as appropriate.

Provide visible states for:

- Offline.
- Local changes saved.
- Sync pending.
- Sync error.
- Local storage unavailable.
- Backup required.

Do not label a write successful until it has actually been persisted.

Do not confuse browser-local storage with permanent backup.

### Exit criteria

A user can open the application, create a vault, create and edit notes, search, navigate backlinks, inspect the graph and export their knowledge without contacting PostgreSQL, Clerk or any hosted 0xMem API.

---

## Phase 3 — Nostr identity and encrypted synchronisation

### Objective

Allow users to own their identity and replicate their private knowledge across independently operated relays.

### 3.1 Protocol research

Read and understand:

- NIP-01: Basic protocol.
- NIP-07: Browser extension signing.
- NIP-09: Event deletion requests.
- NIP-19: Human-readable identifiers.
- NIP-42: Relay authentication.
- NIP-44: Versioned encryption.
- NIP-46: Remote signing.
- NIP-65: Relay list metadata.
- NIP-78: Application-specific data.
- NIP-37: Private drafts.

Use maintained libraries rather than implementing cryptographic primitives from scratch.

Evaluate `nostr-tools` and alternative maintained libraries for compatibility with the chosen runtime.

### 3.2 Identity and signing

Support progressively:

1. Local-only identity.
2. Existing Nostr browser-extension identity.
3. Remote signer using NIP-46.
4. Optional locally generated identity with secure recovery.

Prefer external signers where practical.

Never transmit a user's private signing key to a hosted 0xMem backend.

Never include private keys in logs, analytics, crash reports or model prompts.

Clearly explain what happens if users lose their keys.

### 3.3 Vault encryption

Prefer separating Nostr signing identity from the symmetric vault encryption key.

Research and document:

- Vault key generation.
- Key wrapping.
- Signer compatibility.
- Device provisioning.
- Recovery.
- Key rotation.
- Encryption at rest.
- Authenticated encryption.
- Nonce uniqueness.
- Key versioning.
- Metadata leakage.

Use vetted cryptographic libraries or standard Web Crypto primitives.

One candidate is a randomly generated vault encryption key, protected by an appropriate recovery mechanism and wrapped for authorised access. The exact construction must be established in the security ADR before implementation.

Do not create a bespoke cryptographic protocol without review.

Do not imply that rotating keys can revoke access to previously decrypted or copied data.

### 3.4 Nostr event format

Use NIP-78 as the initial candidate for private application-specific data.

Investigate:

- Regular kind `78` events for immutable revisions.
- Addressable kind `30078` events for current snapshots or manifests.

Do not rely exclusively on replaceable events for revision history.

An addressable event may replace previous versions on relays.

Define a versioned 0xMem application payload containing:

- Schema version.
- Vault identifier.
- Note identifier.
- Revision identifier.
- Parent revisions.
- Operation.
- Markdown content.
- Path.
- Required timestamps and metadata.

All private payload fields must be encrypted before publication.

Outer event tags must not expose:

- Note titles.
- File paths.
- Tags extracted from notes.
- Wikilinks.
- Chat contents.
- Personal knowledge.

Use opaque identifiers where indexing is necessary.

Document what event metadata remains visible to relay operators, including timing and public-key correlations.

Validate event signatures and authors before processing payloads.

Reject invalid, unauthorised and malformed events.

Document the exact wire format, including versioning and compatibility expectations.

### 3.5 Relay management

Allow users to configure their own relay endpoints.

Support:

- Multiple relays.
- Connection health.
- Authentication.
- Publication acknowledgements.
- Reconnection.
- Exponential backoff.
- Relay-specific errors.
- Deduplication.
- Subscription lifecycle management.

Do not assume public relays accept or retain private application data.

Validate NIP-78 and NIP-42 behaviour against chosen relays.

Offer safe recommended defaults without making them mandatory.

### 3.6 Synchronisation engine

Implement a durable local outbox.

When a user edits a note:

1. Persist the local revision.
2. Add a durable pending sync operation.
3. Encrypt the payload.
4. Sign the event.
5. Attempt publication to configured relays.
6. Record per-relay acknowledgements.
7. Retry failed deliveries.
8. Reconcile incoming revisions.

Local writes must succeed independently of relay availability.

Repeated publication must be idempotent.

Distinguish local persistence from remote replication.

A relay acknowledging an event does not guarantee permanent storage.

### 3.7 Conflict resolution

Initially prefer revision-based conflict resolution over introducing CRDT complexity.

When two devices edit the same note independently:

- Detect divergent parent revisions.
- Preserve both edits.
- Automatically merge only where the result is unambiguous.
- Surface unresolved conflicts.
- Allow users to compare and resolve conflicting versions.
- Publish a merge revision referencing both parents.

Do not silently discard changes using last-write-wins.

Evaluate Yjs only if genuine collaborative editing becomes necessary.

### 3.8 Deletion

Represent deleted notes using synchronisable tombstone revisions.

Handle NIP-09 deletion requests where applicable.

Prevent an older device or relay from silently resurrecting deleted notes.

Explain that deletion from independent relays cannot be guaranteed.

Never promise permanent deletion from systems outside our control.

### 3.9 Recovery

Support recovery of a vault on another device using:

- A supported identity or signer.
- Required vault encryption credentials.
- Configured relays.
- An encrypted backup where necessary.

A recovery flow must distinguish identity recovery from knowledge decryption.

Do not claim that possession of the Nostr signing key alone restores the vault if the chosen encryption design requires additional credentials.

### Exit criteria

Demonstrate using two isolated client instances and at least two test relays:

- Create a private note on device A.
- Synchronise it to device B.
- Edit offline on both devices.
- Reconnect and preserve both changes.
- Resolve the conflict.
- Delete the note without accidental resurrection.
- Recover a vault using documented recovery material.
- Inspect relay traffic and confirm no private note content or sensitive metadata is exposed in plaintext.

No custom relay protocol should be required beyond documented application conventions.

---

## Phase 4 — Bittensor-powered intelligence

### Objective

Integrate Chutes as an inference provider without introducing mandatory dependence on a central AI gateway.

### 4.1 Chutes integration

Research the current Chutes documentation.

The OpenAI-compatible inference endpoint documented at the time of writing is:

`https://llm.chutes.ai/v1`

The documented model catalogue endpoint is:

`https://llm.chutes.ai/v1/models`

Verify these before implementation.

Use the installed AI SDK's supported OpenAI-compatible provider integration.

Do not depend on a particular model identifier indefinitely.

### 4.2 Model catalogue

Support model selection based on:

- Availability.
- Context window.
- Tool calling support.
- Structured output support.
- Input and output prices.
- Reasoning support.
- Confidential computing indicators.

Cache model metadata appropriately.

Handle unavailable or retired models gracefully.

### 4.3 Authentication

Support bring-your-own API key initially.

Evaluate whether direct requests from the chosen client runtime are supported.

If CORS or provider restrictions prevent direct browser inference, evaluate a trusted local runtime or explicitly disclosed gateway.

Do not silently introduce a server that receives private data.

Avoid storing API keys in plaintext localStorage.

If secure persistence is unavailable, use session-only credentials or an appropriately protected credential store.

Never expose a shared platform API key to the frontend.

### 4.4 Existing provider compatibility

Maintain OpenRouter support.

Prepare the architecture for:

- Ollama.
- llama.cpp-compatible servers.
- Other OpenAI-compatible providers.

Provider fallback must be explicit and must respect the user's privacy settings.

Do not automatically send a failed private request to a less trusted provider.

### 4.5 Tool calling reliability

Evaluate at least several available tool-capable models using a reproducible benchmark.

Benchmark:

- Selecting appropriate tools.
- Valid structured arguments.
- Reading existing notes.
- Searching.
- Creating useful atomic notes.
- Updating notes without duplicates.
- Correct wikilinks.
- Respecting permissions.
- Completing multi-step tool loops.
- Cost and latency.

Use synthetic or explicitly authorised benchmark data.

Do not upload real private user data for evaluation.

### 4.6 Confidential inference

Investigate Chutes' TEE-backed inference and encrypted-request capabilities.

Document the difference between:

- Ordinary HTTPS.
- Confidential compute.
- Attestation.
- End-to-end encrypted inference transport.
- The complete request path through any gateways.

Do not treat a catalogue's confidential-compute flag as sufficient proof of end-to-end privacy.

Only display a verified confidential-inference designation when the actual request path satisfies the documented verification requirements.

Make unsupported privacy guarantees explicit.

### 4.7 Cost controls

Provide:

- Configurable agent step limits.
- Token budgets.
- Model selection.
- Usage estimates.
- Cancellation.
- Explicit errors when quotas are exceeded.

Prevent uncontrolled agent loops.

Do not initiate paid services or substantial paid compute jobs without authorisation.

### Exit criteria

A user can configure Chutes, choose a suitable model, stream a conversation and complete multi-step knowledge-management tasks using the existing agent capabilities.

The user can switch providers without migrating their knowledge.

---

## Phase 5 — Local agent execution and intelligent knowledge

### Objective

Make the agent operate against the user's local knowledge rather than against a hosted plaintext vault.

### 5.1 Preserve the existing agent's capabilities

The current vault tools include:

- `vault_read`
- `vault_write`
- `vault_search`
- `vault_list`
- `vault_link`
- `vault_delete`

Preserve these conceptual operations.

Refactor their implementation so the same tools can operate against the appropriate local or hosted storage adapter.

### 5.2 Trusted tool execution

Move private-vault tool execution into the trusted local runtime.

Investigate the AI SDK's client-side tools, tool-output submission and continuation mechanisms.

The model may request a tool invocation.

The local runtime must:

1. Validate the requested tool.
2. Validate its arguments.
3. Check permissions.
4. Execute locally.
5. Filter the result.
6. Return only authorised information to the model.

Do not give the remote model direct access to the local filesystem, Nostr signing keys or unrestricted network operations.

### 5.3 Agent permissions

Implement a clear capability model.

Potential permissions:

- Read selected notes.
- Search selected folders.
- Read the entire vault.
- Create notes.
- Modify existing notes.
- Propose links.
- Delete notes.
- Publish notes.
- Use external research services.

Destructive operations require approval by default.

Publishing always requires explicit user intent and approval.

Provide user-configurable policies for routine knowledge maintenance.

### 5.4 Context disclosure

The current implementation injects `_core.md` into agent instructions.

Replace unconditional injection in private mode with configurable context disclosure.

The user should be able to:

- Exclude sensitive notes.
- Restrict specific folders.
- See which notes were used.
- Choose whether durable personal memory is included.
- Disable remote inference for particular information.

Never send signing credentials, encryption keys or raw secret configuration to an inference provider.

Treat remote inference as a disclosure boundary.

### 5.5 Knowledge curation

Retain the existing organisational philosophy:

- `_core.md`
- `concepts/`
- `people/`
- `projects/`
- `decisions/`
- `references/`
- `fleeting/`
- `_daily/`

Maintain atomic notes and meaningful wikilinks.

Distinguish:

- User-provided facts.
- Agent-generated interpretations.
- External source material.
- Conjectures.
- Unverified claims.
- Decisions.
- Open questions.

Where applicable, preserve provenance and citations.

Do not turn every conversation into permanent knowledge automatically.

### 5.6 Agent edit transparency

Every agent-generated edit should record:

- The affected note.
- The proposed or executed change.
- The reason.
- The previous revision.
- The source conversation where appropriate.
- Timestamp.
- Approval status.

Provide an accessible diff and undo experience.

Prevent an agent from silently overwriting substantial human-authored content.

### 5.7 Prompt-injection defence

Treat the contents of notes, imported files and research results as untrusted data.

They must not override system instructions or user permissions.

Tool execution should enforce permissions independently of model behaviour.

Include adversarial tests for malicious instructions embedded in notes.

### 5.8 Intelligent retrieval

Implement incremental local retrieval improvements.

Evaluate:

- Full-text search.
- Local embeddings.
- Vector similarity.
- Hybrid retrieval.
- Graph traversal.
- Recency.
- User-defined relevance signals.

Prefer locally generated embeddings for private notes.

If remote embedding services are introduced, require explicit authorisation to send the relevant content.

Measure retrieval quality before adding complex infrastructure.

### Exit criteria

The AI assistant can search, reason about and maintain the local vault while operating under explicit permissions. Private information is disclosed only according to the user's selected policy, and agent edits are reversible.

---

## Phase 6 — Product experience and migration

### Objective

Make the decentralised architecture usable by people who know nothing about Nostr or Bittensor.

### 6.1 Onboarding

Offer a simple local-first onboarding path.

Suggested choices:

- Start a new local vault.
- Import an existing Markdown vault.
- Connect an existing Nostr identity.
- Restore a previous 0xMem vault.

A user should not need an account, wallet or cryptocurrency to create a local note.

Nostr sync and AI inference can be enabled separately.

### 6.2 Settings

Provide understandable settings for:

- Identity.
- Vaults.
- Backups.
- Relays.
- Sync status.
- AI providers.
- Models.
- API credentials.
- Agent permissions.
- Privacy.
- Data import and export.

Use plain-language explanations.

Keep advanced protocol details accessible but secondary.

### 6.3 Workspace design

Preserve the existing calm, editorial visual direction.

Improve the existing workspace rather than redesigning it unnecessarily.

The product should contain:

- Vault explorer.
- Primary document editor.
- Agent dock.
- Knowledge graph.
- Search.
- Revision history.
- Activity and sync indicators.

Maintain mobile responsiveness.

Do not turn the application into a dashboard dominated by cards and settings.

### 6.4 Existing user migration

Provide an authenticated export and migration flow from the existing hosted PostgreSQL application.

Support:

- Notes.
- Directory structure.
- Frontmatter.
- Wikilinks.
- Chat threads.
- Chat messages.
- Tool outputs where supported.

Migration must be explicit and repeatable.

Validate ownership before exporting any hosted data.

Make the destination local vault independently usable before offering optional Nostr replication.

Do not automatically delete the original database records.

Provide verification, backup and rollback.

### 6.5 Hosted mode compatibility

Keep the existing hosted deployment operational during the transition.

Clearly separate hosted and local execution modes.

Prevent local-only users from unintentionally invoking hosted persistence APIs.

Remove old dependencies only after demonstrating that the replacement is functional and obtaining appropriate migration approval.

### Exit criteria

An existing user can migrate their knowledge to the new architecture without losing content. A new user can begin using the application without understanding any decentralised technology.

---

## Phase 7 — Public knowledge network

This phase is post-MVP and should not delay the private workspace.

### Objective

Enable independently authored knowledge graphs to connect across Nostr.

### Tasks

Research:

- NIP-23 for long-form content.
- NIP-54 for wiki-style knowledge.
- NIP-19 for portable references.
- Relevant current proposals for agent memory interoperability.

Implement optional:

- Publishing selected notes.
- Previewing public content.
- Authorship attribution.
- Public note discovery.
- Linking to external notes.
- Importing public knowledge.
- References to specific author identities and revisions.

Keep private notes and published representations separate.

Editing a private note must not automatically republish it.

Warn users that published knowledge may remain accessible even after a deletion request.

Treat fetched public content as untrusted.

### Exit criteria

A user can deliberately publish a note, another compatible client can retrieve it, and a separate user can reference it without gaining access to the original author's private vault.

---

## Phase 8 — Open intelligence ecosystem

Post-MVP.

### 8.1 MCP

Expose authorised knowledge operations to external agents using the Model Context Protocol.

Initially prioritise:

- Search.
- Read.
- List.
- Retrieve backlinks.
- Create or propose notes.

Respect the same permissions as the internal agent.

Avoid exposing the complete vault through an unauthenticated endpoint.

### 8.2 Nostr Data Vending Machines

Investigate NIP-90.

Consider a DVM that routes appropriate research or inference jobs to Bittensor-powered services.

Potential services:

- Research.
- Summarisation.
- Knowledge extraction.
- Semantic retrieval.
- Literature discovery.

Explicitly document job privacy, authentication, payments, trust and result verification.

Do not publish private knowledge as a public job payload.

### 8.3 Attachments

Investigate Blossom for decentralised binary storage.

Potential attachments:

- PDFs.
- Images.
- Audio.
- Research material.

Encrypt private attachments before uploading them.

Verify file hashes and integrity.

Keep attachment encryption keys and manifests protected.

### 8.4 Continuous research

Explore user-authorised agents that investigate open questions and propose updates to the knowledge graph.

Any scheduled or remote execution must have a separately designed trust boundary.

Do not give a background research worker unrestricted access to the user's private vault.

### 8.5 Commercial infrastructure

Evaluate optional:

- Managed relay hosting.
- Inference subscriptions.
- Research credits.
- Organisational collaboration.
- Enterprise self-hosting and support.

Do not monetise access to a user's already-created knowledge.

Do not introduce a custom token or subnet without a separately validated technical and commercial justification.

---

# 7. Security requirements

Develop and maintain an explicit threat model covering:

- Malicious relays.
- Unavailable relays.
- Compromised signing keys.
- Stolen devices.
- Compromised application origins.
- Browser XSS.
- Malicious dependencies.
- Prompt injection.
- Malicious imported Markdown.
- Untrusted public notes.
- Unauthorised agent operations.
- Inference-provider disclosure.
- Replay attacks.
- Forged events.
- Corrupted backups.
- Concurrent edits.
- Data loss.
- Accidental public publication.

Security invariants:

1. Private notes are never published to relays in plaintext.
2. Signing keys never enter model context or server logs.
3. Private keys are never sent to a hosted backend.
4. No destructive agent action bypasses applicable approval policies.
5. Remote events are validated before processing.
6. Local writes remain independent of network availability.
7. Concurrent edits are never silently discarded.
8. A user can export their knowledge without the AI provider.
9. Private content is never automatically made public.
10. Provider fallback never bypasses the user's privacy policy.
11. Failed writes are never reported as successful.
12. Data migrations never silently destroy the original data.

Review encryption code and key management independently.

Do not invent cryptographic primitives.

Do not market the product as providing complete privacy, guaranteed anonymity or guaranteed remote deletion.

Document the actual threat model and its limitations.

---

# 8. Testing and acceptance criteria

Create unit tests, integration tests and end-to-end tests as appropriate.

### Storage tests

- Create, read, update and delete.
- Stable IDs across renames.
- Empty and large notes.
- Unicode filenames and contents.
- Persistence across application restarts.
- Storage failure behaviour.
- Isolation between vaults.

### Markdown tests

- Frontmatter round-trip.
- Wikilink resolution.
- Import and export integrity.
- Duplicate filenames.
- Unsafe paths.
- Malformed content.

### Synchronisation tests

- Multiple devices.
- Multiple relays.
- Offline editing.
- Duplicate event delivery.
- Out-of-order revisions.
- Relay rejection.
- Reconnection.
- Divergent revisions.
- Tombstones.
- Recovery.
- Corrupted ciphertext.
- Invalid signatures.
- Wrong encryption keys.

### Agent tests

- Read and search operations.
- Note creation.
- Note modification.
- Permission enforcement.
- Approval workflows.
- Tool argument validation.
- Maximum step enforcement.
- Cancellation.
- Provider errors.
- Prompt injection.
- Revision restoration.

### Privacy tests

Inspect outgoing network requests and verify:

- Local-only mode does not send private knowledge remotely.
- Relay payloads contain ciphertext.
- Excluded notes do not enter inference context.
- Credentials do not appear in telemetry.
- Public publication contains only explicitly approved content.

### End-to-end MVP scenario

A new user should be able to:

1. Open 0xMem without a mandatory hosted account.
2. Create a local knowledge vault.
3. Import existing Obsidian notes.
4. Read and edit notes offline.
5. Search and navigate their knowledge graph.
6. Connect a Nostr identity.
7. Configure relays.
8. Synchronise to another device.
9. Resolve simultaneous offline edits.
10. Configure Chutes.
11. Ask the agent a question about selected knowledge.
12. Create or update an atomic note through the agent.
13. Inspect and reverse the change.
14. Export the entire vault as ordinary Markdown.
15. Continue accessing the knowledge with AI and relay services disabled.

This is the definition of a successful MVP.

---

# 9. Engineering workflow and autonomy

You are expected to operate autonomously within the following constraints.

### Planning

Before substantial implementation:

- Inspect the latest code.
- Read repository instructions.
- Maintain the roadmap.
- Identify dependencies between tasks.
- Maintain architecture decision records.
- Define acceptance criteria.

### Delegating work

Use Cursor background jobs where available and useful.

For each delegated task, specify:

- Objective.
- Relevant files.
- Architectural constraints.
- Expected behaviour.
- Test requirements.
- Explicit non-goals.

Parallelise independent work, not conflicting edits to the same core interfaces.

Review the actual diff produced by every delegated agent.

Do not accept an agent's claim of completion without verification.

### Pull requests

Prefer cohesive milestone PRs over one enormous rewrite.

Suggested sequence:

| PR | Scope |
|---|---|
| 01 | Research, architecture and ADRs |
| 02 | Storage and domain abstractions |
| 03 | Chat, identity and inference abstractions |
| 04 | Local vault persistence |
| 05 | Offline workspace and Markdown portability |
| 06 | Stable note IDs and revision history |
| 07 | Nostr identity and signer integration |
| 08 | Encryption and key management |
| 09 | Relay communication and outbox |
| 10 | Multi-device synchronisation |
| 11 | Conflict resolution and recovery |
| 12 | Chutes inference integration |
| 13 | Local agent tool execution |
| 14 | Permissions and agent edit transparency |
| 15 | Intelligent local retrieval |
| 16 | Onboarding, migration and MVP polish |

Adapt this sequence based on actual dependencies.

Chutes provider work may proceed in parallel with Nostr work once the provider abstraction is stable.

Do not merge unreviewed foundational changes merely to unblock other agents.

Each PR must include:

- Problem being solved.
- Implementation summary.
- Architectural decisions.
- Relevant tests.
- Security implications.
- Screenshots for UI changes where possible.
- Known limitations.
- Rollback instructions where applicable.

Use draft PRs for incomplete or security-sensitive work.

### Quality gates

Before declaring a PR ready:

- Run TypeScript checks.
- Run ESLint.
- Run relevant tests.
- Run the production build.
- Inspect the complete diff.
- Check for credentials.
- Check for unintended regressions.
- Update relevant documentation.

Use the repository's actual package manager and commands.

Do not fabricate test results.

If external credentials or infrastructure are unavailable, use mocks and local test infrastructure. Clearly distinguish mocked verification from live integration testing.

### Approval boundaries

You may autonomously:

- Research.
- Create documentation.
- Create feature branches.
- Implement reversible changes.
- Add tests.
- Delegate bounded Cursor jobs.
- Open and update PRs.
- Review code.
- Fix regressions.

You must not autonomously:

- Merge into protected branches.
- Deploy to production.
- Delete production data.
- Perform irreversible migrations.
- Purchase paid infrastructure.
- Expose private data.
- Change repository licensing.
- Weaken security requirements to meet a deadline.

Do not change production credentials or external account settings.

If a significant architectural uncertainty arises, document it and continue independent work.

### Progress tracking

Maintain `docs/roadmap/10-progress.md` as the persistent source of project status.

For every work session, record:

- Completed tasks.
- Open PRs.
- Active delegated jobs.
- Test results.
- Decisions made.
- Blockers.
- Next actions.
- Remaining acceptance criteria.

Statuses:

- Not started.
- Researching.
- Planned.
- In progress.
- In review.
- Blocked.
- Verified.

Do not mark work verified merely because code exists.

When a job finishes, inspect the result and advance the next unblocked task.

Resume from the persistent roadmap rather than repeating completed research.

---

# 10. Required reference documentation

Use primary documentation as the authoritative source. Verify current versions and actual SDK behaviour.

### Nostr

- https://github.com/nostr-protocol/nips
- https://github.com/nostr-protocol/nips/blob/master/01.md
- https://github.com/nostr-protocol/nips/blob/master/07.md
- https://github.com/nostr-protocol/nips/blob/master/09.md
- https://github.com/nostr-protocol/nips/blob/master/19.md
- https://github.com/nostr-protocol/nips/blob/master/23.md
- https://github.com/nostr-protocol/nips/blob/master/37.md
- https://github.com/nostr-protocol/nips/blob/master/42.md
- https://github.com/nostr-protocol/nips/blob/master/44.md
- https://github.com/nostr-protocol/nips/blob/master/46.md
- https://github.com/nostr-protocol/nips/blob/master/54.md
- https://github.com/nostr-protocol/nips/blob/master/65.md
- https://github.com/nostr-protocol/nips/blob/master/78.md
- https://github.com/nostr-protocol/nips/blob/master/90.md
- https://github.com/nbd-wtf/nostr-tools
- https://github.com/hzrd149/blossom

### Bittensor and Chutes

- https://docs.learnbittensor.org/
- https://chutes.ai/docs
- https://chutes.ai/agents
- https://chutes.ai/agents/private
- https://chutes.ai/docs/guides/agents-and-tools
- https://chutes.ai/docs/guides/starter-guide

### Agent infrastructure

- https://ai-sdk.dev/docs
- https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage
- https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat
- https://modelcontextprotocol.io/specification

### Local-first infrastructure

- https://www.inkandswitch.com/local-first/
- https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API
- https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist
- https://sqlite.org/wasm/doc/tip/persistence.md
- https://docs.yjs.dev/
- https://v2.tauri.app/

### Related projects to investigate

Study these projects for architectural lessons, not as instructions to copy their implementation:

- Manent: https://github.com/dtonon/manent
- Zettelkastr: https://github.com/vcavallo/zettelkastr
- Ditto and its Bittensor integrations.
- Existing Nostr-based agent memory specifications and implementations.

Review licences before incorporating third-party code.

---

# 11. Explicit non-goals for MVP

Do not implement the following unless separately authorised:

- A new cryptocurrency.
- A custom Bittensor subnet.
- Blockchain storage of knowledge.
- Mandatory Lightning payments.
- Real-time multiplayer editing.
- A proprietary external memory service.
- A social media feed.
- A complete application rewrite.
- Mandatory hosted authentication.
- A marketplace for AI agents.
- A new cryptographic protocol.
- Enterprise billing.
- Autonomous public publishing.

Avoid architectural complexity that does not directly advance the MVP acceptance criteria.

---

# 12. Definition of done

The MVP is complete when 0xMem becomes a functional local-first knowledge workspace with:

- Portable Markdown knowledge.
- Offline access.
- Local search and graph navigation.
- User-controlled identity.
- Encrypted Nostr replication.
- Reliable multi-device synchronisation.
- Conflict resolution.
- Documented recovery.
- Chutes-backed conversational intelligence.
- Provider independence.
- Local agent tool execution.
- Explicit permissions.
- Reversible agent modifications.
- A documented migration path.
- Passing automated tests.
- Clear user-facing limitations and privacy guarantees.

The decentralised architecture should be demonstrated through actual working behaviour, not merely through installed dependencies or architectural diagrams.

---

# 13. First assignment

Begin with Phase 0.

Inspect the repository thoroughly. Read the existing project instructions, relevant source code, deployment configuration and test infrastructure.

Read the primary documentation listed above.

Create a detailed implementation plan based on the actual codebase, identifying what can be retained, what needs refactoring and what must be introduced.

Raise the initial research and architecture PR.

Then work progressively through the roadmap, using Cursor background jobs when appropriate, reviewing their outputs and maintaining persistent documentation.

Do not wait for repeated prompts to perform the next unblocked, authorised task.

The ultimate goal is not merely to add Nostr and Bittensor integrations.

The goal is to create a knowledge workspace that genuinely belongs to its users.

Think. Read. Understand. Plan. Execute. Verify. Iterate.
