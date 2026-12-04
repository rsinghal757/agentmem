# Nostr protocol plan

Primary references: [NIPs repo](https://github.com/nostr-protocol/nips). Phase 0 read NIP-78 text; others summarized from spec — verify during PR 07–09.

## NIP map for 0xMem

| NIP | Use in 0xMem |
|-----|----------------|
| **01** | Events, IDs, signatures, subscriptions |
| **07** | Browser extension signer (`window.nostr`) |
| **09** | Deletion requests for published or synced events |
| **19** | `note1…` / `nevent1…` display and future public refs |
| **23** | Long-form public articles (Phase 7) |
| **37** | Private drafts — evaluate vs local-only drafts |
| **42** | Relay AUTH before private kind fetch/publish |
| **44** | Versioned encryption for event `content` (vault payloads) |
| **46** | Bunker / remote signer for mobile |
| **54** | Wiki public markup (Phase 7) |
| **65** | Relay list metadata (`kind:10002`) |
| **78** | App-specific data — **primary** for private revisions |
| **90** | DVM jobs (post-MVP research) |

## Library

**nostr-tools** (MIT) — default choice pending bundle + NIP-44 audit in PR 07. Do not implement crypto primitives manually.

## Event shape (proposal)

### Immutable revision — kind `78`

- `d` tag: opaque grouping, e.g. `0xmem:v1:revision:{revisionId}`
- Additional tags: **opaque only** — `k` vault id, `n` note id, `r` revision id (no titles/paths/tags in cleartext)
- `content`: NIP-44 encrypts JSON payload:

```json
{
  "schema": 1,
  "vaultId": "…",
  "noteId": "…",
  "revisionId": "…",
  "parentRevisionIds": ["…"],
  "op": "create|update|delete",
  "path": "concepts/foo.md",
  "markdown": "…",
  "timestamp": "ISO-8601",
  "meta": { "agent": false }
}
```

### Optional snapshot — kind `30078`

- Addressable manifest per note or vault header (latest path, head revision id) for faster catch-up.
- **Not** a substitute for immutable revision history (replaceable events can drop history on relays).

## Relay expectations (NIP-78)

Relays **SHOULD** require NIP-42 AUTH for kinds 78/30078 and only serve to author pubkey. Test each configured relay; do not assume public relays retain private data.

## Blossom (attachments)

[hzrd149/blossom](https://github.com/hzrd149/blossom) — decentralized blobs; Phase 8+ for encrypted attachments. Not MVP-critical.

## Related projects (licences)

| Project | Licence | Lesson |
|---------|---------|--------|
| **Manent** (dtonon) | **No licence file on GitHub** — do not copy code | Encrypted Nostr notes client (C) |
| **Zettelkastr** (vcavallo) | MIT | Obsidian ↔ Nostr wiki patterns |

## Sync protocol (outline)

1. Local outbox after each committed revision.
2. Encrypt → sign → publish to user relay list (NIP-65).
3. Subscribe with `since` + `authors` + tag filters on opaque ids.
4. Verify signature, author, schema version, decrypt, insert revision DAG.
5. Idempotent event id handling / duplicate delivery.

## Open questions

- Standard tag naming for 0xMem within NIP-78 `d` tag conventions — coordinate before public interop.
- Multi-writer vaults (same vault key, multiple npubs) — post-MVP.
- Whether to use NIP-37 for in-progress drafts or only local DB.

## Status

Wire format **Proposed** — requires Rohit/security review before implementation (ADR 007).