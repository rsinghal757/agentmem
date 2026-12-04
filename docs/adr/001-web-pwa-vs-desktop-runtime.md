# ADR 001: Web/PWA vs desktop runtime

## Status

Proposed

## Problem

0xMem must work offline with durable storage and optional sync. We need a primary delivery vehicle that matches local-first goals without abandoning the existing Next.js web app.

## Context

The codebase is a Next.js 16 workspace with PWA manifest assets (`public/icons`, `manifest.ts`). Railway hosts a web deployment. Tauri 2 offers native SQLite and filesystem access but adds release complexity.

## Considered alternatives

1. **Browser PWA only** — IndexedDB/OPFS, service worker caching.
2. **Tauri desktop first** — Native shell wraps web UI.
3. **Electron** — Heavier footprint; rejected for MVP.
4. **Capacitor mobile** — Defer until mobile-specific UX.

## Chosen approach

**PWA-first** on the current Next.js app; **optional Tauri** distribution later reusing the same local storage interfaces.

## Reasoning

Preserves hosted deployment, minimizes rewrite, enables incremental offline features. Desktop users who need stronger durability can adopt Tauri without blocking web MVP.

## Trade-offs

- Browser storage eviction and quota limits.
- NIP-07 extension signing fits web; secure key storage harder than OS keychain unless Tauri.

## Security implications

Web origin is a large XSS surface; native shell reduces some browser extension risks but adds auto-update trust.

## Reversibility

High — Tauri can ship as additional artifact; abstractions do not preclude it.