# Security and threat model

## Assets to protect

| Asset | Sensitivity |
|-------|-------------|
| Note Markdown bodies | High |
| Chat transcripts & tool outputs | High |
| Vault encryption keys | Critical |
| Nostr signing keys | Critical |
| Search / graph indexes | High (leak titles/terms if cleartext) |
| API keys (OpenRouter, Chutes) | High |
| User identity (npub, email via Clerk) | Medium |

## Adversaries

- Malicious relays (read metadata, withhold, replay, inject events)
- Network observers (traffic analysis on relay WebSockets)
- Compromised inference provider (prompt/context disclosure)
- XSS in 0xMem origin (steal IDB, keys in memory, session tokens)
- Malicious Markdown / wikilink / import zip (path traversal, prompt injection)
- Forged Nostr events (wrong pubkey, tampered ciphertext)
- Stolen unlocked device
- Insider with hosted DB access (hosted mode)

## Invariants (from master spec)

1. Private note bodies never on relays in plaintext.
2. Signing keys never in model context or server logs.
3. Private keys never sent to 0xMem backend.
4. Destructive agent actions require policy / approval.
5. Remote events validated before merge.
6. Local writes succeed without network.
7. Concurrent edits not silently discarded.
8. Export works without AI provider.
9. No auto-publication of private notes.
10. Provider fallback respects privacy policy.
11. Failed writes never reported as success.
12. Migrations preserve originals.

## Current gap analysis

| Invariant | Today |
|-----------|-------|
| 1–3 | **Fail** — hosted PG holds plaintext; server runs tools |
| 4 | **Partial** — no permission matrix |
| 5–7 | **N/A / Fail** — no sync; LWW on path |
| 8 | **Partial** — no export UI |
| 9 | **Pass** — no publish path |
| 10 | **N/A** — single provider |
| 11 | **Fail** — DB missing → silent no-op write |
| 12 | **Partial** — legacy migration moves rows |

## Controls (target)

| Control | Phase |
|---------|-------|
| NIP-44 payload encryption | 8 |
| Separate vault key from signing key | 8 |
| Outbox only after local commit | 9 |
| Signature + schema validation | 9 |
| Client-side tool execution in private mode | 13 |
| Configurable context disclosure (replace `_core` auto-inject) | 14 |
| Import path sanitization | 5 |
| Prompt-injection tests (note body in search results) | 14 |
| `experimental_toolApprovalSecret` or client tools for sensitive ops | 13–14 |

## Metadata leakage (honest disclosure)

Even with encrypted `content`, relays see: author pubkey, event kind, timestamps, ws IP, opaque tags, event volume correlations. We cannot promise anonymity or guaranteed remote deletion.

## Confidential inference (Chutes)

Catalog `confidential_compute: true` indicates TEE-backed deployment on provider side — **not** equivalent to end-to-end encryption from client. Document actual TLS path and whether request bodies are visible to gateway. Verified 2026-12-04: `/v1/models` returns `supported_features` including `tools` and `confidential_compute` per model.

## Incident / key loss

- Lost signing key → cannot publish as that identity; recovery via new npub + vault key backup.
- Lost vault key → ciphertext permanently unreadable; state this in UX.

## Review requirements

Independent review before shipping: encryption wrap construction, NIP-44 nonce handling, key backup format.

## Open questions

- Threat acceptance for hosted mode coexistence (Clerk + PG) during migration.
- Whether server-side inference ever allowed for private vault or strictly local tools + redacted context.