# NIP-01 timestamp pagination and relay completeness

## What NIP-01 gives us

Revision sync paginates kind-78 events with REQ filters using `since` / `until` /
`limit` (newest-first). When a page returns events that share a `created_at`
boundary, the client holds `until` at that timestamp until the boundary is
drained, then steps to `created_at - 1`.

## What NIP-01 cannot prove

Relays may silently truncate REQ responses below the requested `limit` without a
NOTICE and without advertising `limitation.max_limit` (NIP-11). Under a silent
cap `C`:

- A cardinality probe that asks for `limit + 1` still returns at most `C`.
- Stepping `until` to `T - 1` after collecting `C` events at timestamp `T` yields
  an **empty** page even when more events at `T` remain on the relay.
- That empty page is **not** evidence that every event at `T` was retrieved.

Silent caps of particular interest (all produce false `verified_complete` if
treated as exhausted):

| Silent cap | Same-`created_at` store | Failure mode without this guard |
| ---------- | ----------------------- | ------------------------------- |
| `1`        | ≥2 events               | Probe returns 1; empty at T−1   |
| `5`        | 8 events                | Probe returns 5; empty at T−1   |
| `200` (default page size) | 201 events | Probe returns 200; empty at T−1 |

## Role of NIP-11

`limitation.max_limit` is an **advertised** relay capability. When present and
a same-timestamp probe returns **strictly fewer** than `max_limit`, the client
treats that as best-effort headroom evidence for `verified_complete`.

NIP-11 is **not** a cryptographic guarantee. Relays can lie, omit the field, or
enforce a lower silent cap than advertised. Missing / failed NIP-11 lookup falls
back to the conservative `unverified_ambiguous` path for shapes that look like
silent caps.

## Client completeness states

| State | Meaning | Watermark |
| ----- | ------- | --------- |
| `verified_complete` | Exhaustion proven under the rules above | May advance |
| `unverified_ambiguous` | Silent cap cannot be ruled out | Must **not** advance |
| `incomplete_capped` | NOTICE / known NIP-11 cap / hard truncation | Must **not** advance |

Ambiguous and capped pulls still apply partially retrieved events and keep
reconciliation eligible. After a same-timestamp boundary is marked
`unverified_ambiguous`, pagination continues best-effort below that boundary so
older distinct timestamps are not starved; the pull stays ambiguous and
watermarks stay frozen. Soft ambiguity is surfaced in sync status and must not
enter a fatal sync-error loop on otherwise healthy relays.

## Operational guidance

- Prefer relays that advertise a truthful NIP-11 `max_limit` and emit truncation
  NOTICEs when capping.
- Do not treat “empty page after `until = T - 1`” alone as a completeness proof
  when the prior boundary was same-timestamp and uncapped-headroom was unproven.
- Full reconciliation remains the recovery path when watermarks stay unhydrated.
