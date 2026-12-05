# PR 14 — Permissions and agent edit transparency

## Problem

PR 13 moved vault tool execution to the browser in local mode, but there was no capability model, no destructive-action approvals, no configurable context disclosure, and no audit trail for agent edits.

## Scope

- Permission engine (`src/lib/agent/permissions/*`) with read scope, create/update/delete/link gates, and approval defaults.
- Configurable context disclosure (toggle `_core.md`, excluded paths, “notes used this turn” UI).
- AI SDK tool approvals for destructive server/client tools; local overwrite confirmations in `AgentDock`.
- IndexedDB agent edit audit log (separate DB `agentmem-agent-audit`).
- Hosted settings persistence migration `0008_user_agent_settings.sql`.
- Settings UI at `/settings/agent`.

## Acceptance criteria

| Criterion | Verification |
|-----------|----------------|
| Permission checks independent of model output | `permissions/check.test.ts`, `permission-aware-vault-tools.ts` |
| Client cannot relax authoritative policy | `permissions/merge.test.ts`, chat `resolveAgentSettingsForChat` |
| Destructive ops require approval by default | `tools.test.ts`, `ToolApprovalCard` / `AgentLocalWriteApproval` |
| Context disclosure replaces unconditional `_core` inject | `context-disclosure.ts`, `system-prompt.ts`, `AgentDock` transport |
| Agent edits recorded with diff summary | `agent-edit-audit.ts`, `record-agent-edit.ts`, IDB store |
| Prompt-injection hygiene on excerpts | `prompt-injection.test.ts` |
| Unit + regression tests pass | `bun test` |

## Rollback

Revert PR. Drop `user_agent_settings` table if migration was applied. Clear browser `agentmem-agent-audit` IndexedDB. No changes to vault note storage schema.