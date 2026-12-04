# ADR 011: Legacy data migration

## Status

Proposed

## Problem

Existing users have data in PostgreSQL under Clerk ids. Development DBs may use `DEFAULT_USER_ID` migration that reassigns legacy rows to first login.

## Context

`migrateLegacyUserData` in `src/lib/auth.ts`. Master spec requires explicit export, verification, no silent deletion.

## Considered alternatives

1. Authenticated ZIP export + client import (chosen for user migration).
2. In-place dual-write PG + local (complex).
3. Automatic background sync to Nostr (reject without consent).
4. Keep legacy migration heuristic (reject for production).

## Chosen approach

**Explicit export/import** for production migration. **Disable or gate** automatic legacy user reassignment behind env flag default off in production. Preserve PG data until user confirms deletion.

## Reasoning

Meets security invariants 11–12; user-visible process.

## Trade-offs

Extra steps for existing users.

## Security implications

Export endpoint must enforce Clerk auth and rate limits; validate ownership.

## Reversibility

Export files are user-owned backups.