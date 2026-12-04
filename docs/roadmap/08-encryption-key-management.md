# 0xMem PR 08 — Encryption & key management

**Status:** In progress (branch `cursor/pr-08-encryption-key-management-c47a`)  
**Depends on:** PR 07 (Nostr identity & signer)  
**ADR:** [006-encryption-and-key-recovery](../adr/006-encryption-and-key-recovery.md), [005-identity-and-signer-architecture](../adr/005-identity-and-signer-architecture.md)

## Objective

Introduce a **client-side vault encryption key** (separate from the Nostr signing key), authenticated encryption for note bodies at rest (IndexedDB and optional hosted ciphertext transport), and NIP-44 helpers for future NIP-78 sync payloads — without weakening existing security checks or forcing migration of legacy plaintext notes.

## Scope (this PR)

| In scope | Out of scope |
|----------|----------------|
| Random 256-bit vault key; PBKDF2 + AES-GCM wrap with user passphrase (Web Crypto) | Relay outbox publish (PR 09) |
| Opt-in enablement; legacy plaintext notes keep working | Mandatory re-encryption of entire vault |
| `EncryptedVaultStorage` decorator for IndexedDB | Per-note key hierarchy |
| Hosted API ciphertext transport when encryption enabled | Server-side decryption |
| NIP-44 JSON payload encrypt/decrypt helpers | Attachment / Blossom encryption |
| Settings UI: enable, unlock, lock, export wrap blob, rotate key | Recovery phrase UX (ADR open question) |
| Additive DB flag `user_vault_encryption_settings` (no key material) | Wrapping local `nsec` at rest (follow-up) |

## Cryptographic construction

- **Vault key:** 32 random bytes (`crypto.getRandomValues`).
- **Wrap:** PBKDF2-HMAC-SHA256, 310 000 iterations, 16-byte salt, derive AES-256-GCM key; 12-byte random IV per wrap; ciphertext includes GCM tag (Web Crypto).
- **Note envelope:** AES-256-GCM per blob; unique 12-byte IV per write; optional AAD binds `userId` + normalized path (prevents ciphertext swapping).
- **Wire / sync payload:** NIP-44 v2 via existing `NostrSigner` (`nostr-tools/nip44`) — encrypt JSON to self pubkey for relay-bound blobs (PR 09 consumes this).

Keys and passphrases **never** appear in logs, API request bodies (except ciphertext), or PostgreSQL.

## Acceptance criteria

1. User can enable vault encryption, set passphrase, unlock session; wrapped key persists locally only.
2. With encryption enabled and session unlocked, new/updated local notes persist as envelopes; legacy plaintext notes still readable.
3. With encryption enabled and session **locked**, encrypted notes cannot be read; plaintext legacy notes still readable.
4. Wrong passphrase on unlock fails without corrupting stored wrap.
5. Tampered ciphertext / wrong vault key fails AEAD verification.
6. Key rotation produces new wrap + new `keyId`; optional re-wrap of note blobs with new key (documented: old relay copies remain decryptable with old key).
7. `local_key_storage_changed` still blocks NIP-44 when persisted Nostr key drifted (PR 07 regression).
8. When server flag `at_rest_encryption_enabled` is true, vault file PUT must be an envelope; server read returns opaque blob without parsing Markdown metadata.
9. Tests cover round-trip, wrong key, tampering, rotation, signer mismatch, IDB path, and hosted fetch body inspection (no Markdown plaintext).
10. `bun run typecheck`, `lint`, `test`, `build` pass.

## Recovery & lockout semantics

- **Lost passphrase:** Wrapped vault key cannot be unwrapped; encrypted note bodies are **permanently unreadable**. Export the wrap JSON from settings and store offline — still requires passphrase.
- **Lost signing key:** Identity recovery is separate (PR 07); does **not** restore vault plaintext without vault passphrase/wrap.
- **Rotation:** Generates new vault key; user must re-encrypt existing encrypted notes explicitly; copies decrypted elsewhere remain readable.

## Security review checklist (PR author)

- [x] Unique IV per AES-GCM operation
- [x] No key material on server
- [x] Opt-in; no silent plaintext downgrade when server flag set
- [x] AAD binds path + user for note envelopes
- [ ] Independent review by Rohit before promotion to `main`