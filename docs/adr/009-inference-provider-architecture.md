# ADR 009: Inference provider architecture

## Status

Proposed

## Problem

Hardcoded OpenRouter blocks Chutes and local models; privacy policies need per-provider routing.

## Context

`createAgent` uses `@openrouter/ai-sdk-provider`. Chutes exposes OpenAI-compatible API; model list includes `tools` and `confidential_compute` flags.

## Considered alternatives

1. Provider registry + AI SDK `createOpenAI` compatible factories.
2. Separate code path per provider (reject).
3. Single gateway proxy for all traffic (reject — central disclosure).

## Chosen approach

**Registry** of providers with metadata-driven model pickers; OpenRouter and Chutes as first implementations; user-supplied keys; explicit privacy class; **no automatic fallback** to weaker privacy tier.

For browser CORS blocks: optional **user-controlled** local proxy (Tauri sidecar or localhost helper), not silent hosted proxy of note content.

## Reasoning

Matches provider independence principle; reuse AI SDK streams and tool loops.

## Trade-offs

CORS may force server route for some providers in hosted mode — document disclosure.

## Security implications

API keys stored in session or OS secure storage, not plaintext localStorage when avoidable.

## Reversibility

High — add providers without vault changes.