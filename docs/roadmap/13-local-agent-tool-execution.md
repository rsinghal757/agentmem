# PR 13 — Local agent tool execution

## Problem

In local vault mode the workspace reads and writes IndexedDB, but the agent still executed all six `vault_*` tools on the server against hosted Postgres — a trust-boundary mismatch and source of confusing UX.

## Scope

- Preserve the six vault tools (`vault_read`, `vault_write`, `vault_search`, `vault_list`, `vault_link`, `vault_delete`).
- When `vaultMode === "local"`, define tools **without** server `execute`; the browser runs shared executors via AI SDK `onToolCall` / `addToolOutput` / `lastAssistantMessageIsCompleteWithToolCalls`.
- Inject `_core.md` from the local vault (client-supplied context) into agent instructions; avoid server reads of hosted `_core` in local mode.
- Hosted mode unchanged: server-side `execute` against Postgres.

Out of scope (PR 14+): permission engine, destructive approvals, edit audit log.

## Acceptance criteria

| Criterion | Verification |
|-----------|----------------|
| Local mode tools omit server execute | `src/lib/vault/tools.test.ts` |
| Shared executors cover all six operations | `src/lib/vault/vault-tool-executors.test.ts` |
| Agent uses client tools + local core context | `createAgent({ localVaultMode })`, `AgentDock` transport body |
| Hosted mode still server-executes | `createVaultTools` default `execution: server` |
| Unit + regression tests pass | `bun test` |

## Rollback

Revert PR; set `vaultMode` to hosted. No database migration.