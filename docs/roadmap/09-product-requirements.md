# Product requirements (MVP)

Condensed from master spec §8 and §12 in [`00-master-plan.md`](./00-master-plan.md).

## User stories (MVP)

1. **Local start** — Open app without mandatory account; create vault.
2. **Import** — Bring Obsidian/Markdown folder or ZIP.
3. **Offline edit** — Read/write/search/graph without network.
4. **Own identity** — Connect Nostr signer (extension or generated with backup warning).
5. **Sync** — Configure relays; replicate encrypted notes to second device.
6. **Conflict** — Offline concurrent edits produce visible branches; user merges.
7. **AI** — Configure Chutes or OpenRouter; ask questions with permissioned context.
8. **Agent writes** — Create/update atomic notes with diff + undo.
9. **Export** — Full Markdown ZIP anytime.
10. **Migrate** — Hosted user exports Postgres-backed vault to local.

## Non-functional

- Responsive workspace (retain current layout).
- Plain-language settings; protocol jargon secondary.
- Works with AI and sync disabled after setup.
- No auto-publish.

## Explicit non-goals (MVP)

Social feed, multiplayer CRDT editing, custom token, mandatory payments, public knowledge network (Phase 7), MCP server (Phase 8).

## MVP E2E scenario (acceptance checklist)

- [ ] Open without hosted account
- [ ] Create local vault
- [ ] Import Obsidian notes
- [ ] Edit offline
- [ ] Search and graph
- [ ] Connect Nostr identity
- [ ] Configure relays
- [ ] Sync to second device
- [ ] Resolve offline conflict
- [ ] Configure Chutes
- [ ] Agent Q&A on selected knowledge
- [ ] Agent creates/updates note
- [ ] Inspect and reverse change
- [ ] Export Markdown ZIP
- [ ] Disable AI + relays; vault still usable

## Success metrics (engineering)

- Contract tests pass for all storage adapters.
- Privacy test: relay capture shows only ciphertext for private notes.
- No P0 security invariant violations in `05-security-and-threat-model.md`.