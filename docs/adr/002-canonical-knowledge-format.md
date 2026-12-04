# ADR 002: Canonical knowledge format

## Status

Proposed

## Problem

Users must own knowledge outside 0xMem. The system needs a portable, tool-friendly representation.

## Context

AgentMem already stores Markdown with YAML frontmatter (`gray-matter`), wikilinks `[[...]]`, and note types aligned with Zettelkasten folders. Visual editor round-trips source via `markdown-html.ts`.

## Considered alternatives

1. **Markdown + YAML frontmatter** (Obsidian-compatible).
2. JSON-LD note documents.
3. Proprietary block tree (Notion-like).
4. Nostr events as canonical (no local Markdown file).

## Chosen approach

**Markdown files with YAML frontmatter** as canonical human-readable form; Nostr events are a **replication encoding**, not the source of truth.

## Reasoning

Matches product vision, existing code, import/export expectations, and user mental models.

## Trade-offs

Frontmatter/schema drift across importers; need `schemaVersion` in app metadata layer.

## Security implications

Markdown is untrusted input (XSS via preview, prompt injection). Sanitize HTML preview; treat body as data in agent prompts.

## Reversibility

High — export remains industry-standard files.