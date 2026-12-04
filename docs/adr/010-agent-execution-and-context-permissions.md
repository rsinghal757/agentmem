# ADR 010: Agent execution and context permissions

## Status

Proposed

## Problem

Server-side tool execution exposes hosted vault plaintext to the deployment operator and model vendor. Users need control over what the agent reads, writes, and sends remotely.

## Context

AI SDK supports server tools with `execute` and client tools via `useChat` `onToolCall` / `addToolOutput`. Current agent injects `_core.md` unconditionally.

## Considered alternatives

1. Client-side tool execution for local private mode; server tools for hosted mode only.
2. All server-side with trust in operator (status quo).
3. Federated tools via MCP only (defer).

## Chosen approach

**Permission engine** + **client-side vault tool execution** when vault is local. Hosted mode may retain server execute until phased out. Configurable context inclusion replaces unconditional `_core` inject. Destructive ops require approval by default.

Tool loop enforces permissions independently of model output (prompt-injection resistance).

## Reasoning

Separates remote inference (disclosure boundary) from local data access (trust boundary).

## Trade-offs

More complex chat transport (tool results from browser). Multi-step loops need careful UX.

## Security implications

Primary control against exfiltration and malicious notes instructing overrides.

## Reversibility

High — hosted path can remain during migration.