# 0xMem PR 09 — Relay communication & outbox

**Status:** In progress (branch `cursor/pr-09-relay-communication-outbox-e9e1`)  
**Depends on:** PR 08 (encryption & key management, #68)  
**ADR:** [007-nostr-event-format](../adr/007-nostr-event-format.md), [006-encryption-and-key-recovery](../adr/006-encryption-and-key-recovery.md)

## Objective

Durable local **outbox**, encrypted NIP-78 kind `78` publish to user-configured relays with **NIP-42 AUTH**, per-relay acknowledgements, retry/backoff, and inbound subscription with signature/schema validation — without plaintext note bodies on the wire.

## Scope (this PR)

| In scope | Out of scope |
|----------|----------------|
| IndexedDB outbox + per-relay publication ledger (IDB v7) | Full two-device E2E harness (PR 10) |
| Kind `78` immutable revision events (NIP-44 `content`) | Kind `30078` manifests (optional follow-up) |
| Opaque `d` / `k` / `n` / `r` tags; no cleartext paths/titles on events | NIP-09 deletion publish UI |
| Relay URL config (local + optional hosted mirror migration `0009`) | NIP-65 relay list events |
| `SimplePool` publish with NIP-42 `onauth` | Mandatory sync / auto-enable |
| Subscribe + decrypt + validate + ingest revision when linear | Conflict branches UI (PR 11) |
| Mock in-process relay for unit/integration tests | Docker strfry in CI (documented only) |
| Post-write enqueue when sync enabled + signer present | Server-side relay proxy |

## Acceptance criteria

1. Local note write creates/updates revision **and** durable outbox row when relay sync is enabled.
2. Outbox flush encrypts payload (NIP-44 to self), signs kind `78`, publishes to all configured relays.
3. Per-relay `ok` / failure recorded; failures retry with exponential backoff.
4. Re-flush of the same revision is idempotent (same event id or skip published).
5. NIP-42 AUTH challenge on mock relay: client authenticates and publish succeeds.
6. Inbound event: wrong author, bad signature, or non-schema payload rejected.
7. Wire `content` and event tags never contain note markdown, titles, or paths.
8. Hosted `user_nostr_relay_settings` is additive (`0009`); no secrets in PostgreSQL.
9. Table-driven tests cover outbox state machine (pending → publishing → published/failed), locked signer, offline flush.
10. `bun run typecheck`, `lint`, `test`, `build` pass.

## Docker relay (manual / nightly)

```bash
docker run --rm -p 7777:7777 ghcr.io/hoytech/strfry:latest
# Configure ws://127.0.0.1:7777 in relay settings for live smoke.
```

## Sync vault identity

- **Plaintext / offline sync:** `vaultId` is derived deterministically from the Nostr signer public key (`SHA-256("0xmem:sync-vault:v1:" + pubkeyHex)` → UUID-shaped id) so two fresh browsers with the same signer share one vault namespace without a server.
- **At-rest encryption enabled:** the wrapped-key `vaultId` remains canonical (see PR 08 / encryption reconcile); outbox rows are re-keyed once from any legacy random offline id or prior derived id.
- **No signer:** pull/publish are no-ops (no random vault id minting on sync paths).

## Security checklist

- [x] Private fields only inside NIP-44 ciphertext
- [x] Validate author === expected pubkey before ingest
- [x] No passphrase / vault key / nsec in outbox rows
- [x] Client does not trust relay-supplied vaultId without matching local vault
- [ ] Live relay matrix with strfry (manual)