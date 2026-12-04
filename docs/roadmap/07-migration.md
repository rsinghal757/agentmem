# Migration and rollback

## Tracks

### A — Codebase evolution (all users)

Incremental PRs per [`00b-implementation-plan.md`](./00b-implementation-plan.md). Rollback = revert git deploy; database schema changes via Drizzle must stay backward compatible until approved cutover.

### B — Hosted PostgreSQL → local vault (existing AgentMem users)

**Goals**: Explicit, verifiable export; no silent deletion of server data; destination vault usable offline before optional Nostr enable.

**Proposed flow** (PR 16):

1. User authenticates via Clerk (prove ownership).
2. Server assembles export package: notes (path, content), threads, messages/parts.
3. Download ZIP (Markdown tree + `chats.json` + manifest checksum).
4. Client imports into local vault (PR 05), assigns new stable `noteId`s while preserving paths.
5. User confirms import hash; optional “mark export consumed” flag — **does not** delete PG rows without separate explicit action.

### C — Legacy `DEFAULT_USER_ID` migration

Current `migrateLegacyUserData` reassigns rows to first Clerk user without data. **Freeze** behaviour in hosted prod; replace with explicit admin tool or one-time claim token (PR 02/07).

### D — Nostr sync enablement

Not a migration — new credentials (npub, vault key backup). Import existing local vault into sync by publishing head revisions.

## Rollback

| Change | Rollback |
|--------|----------|
| Local-only mode | Clear site data; re-import ZIP |
| Nostr sync | Stop publish; use local head; relays may retain ciphertext |
| Provider swap | Settings only |
| Failed import | Keep pre-import backup snapshot (versioned format) |

## Versioned backup format (in addition to Markdown ZIP)

JSON manifest + revisions for full restore of agent audit trail — spec in PR 05.

## Data validation on import

- Reject `..` paths, absolute paths, symlink tricks in ZIP.
- Max file size limits.
- UTF-8 normalization for paths.

## Approval gates

- Dropping Clerk requirement on hosted product URL.
- Bulk deletion of production `vault_notes` after migration.
- Automatic relay publish on import.

## Open questions

- Chat export format alignment with AI SDK `UIMessage` types long term.
- Multi-vault per user on hosted vs single vault assumption.