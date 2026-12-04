# ADR 006: Encryption and key recovery

## Status

Proposed

## Problem

Private vault data on relays must be confidential. Users must understand recovery and limits of key rotation.

## Context

NIP-44 for event payload encryption. Signing key (secp256k1) is poor vault KEK — use separate symmetric vault key.

## Considered alternatives

1. Random 256-bit vault key; backup as encrypted export / recovery phrase (details TBD).
2. Password-derived key only (PBKDF2/Argon2).
3. Encrypt notes per-note keys (more rotation flexibility, more complexity).
4. Signer-derived shared secret (reject as sole mechanism).

## Chosen approach

**Random vault encryption key (AES-GCM or XChaCha20-Poly1305 via Web Crypto / audited lib)**; encrypt private payloads before Nostr publish; wrap vault key for device provisioning using mechanism **to be finalized** (candidate: recovery phrase encoding key material — requires Rohit review).

NIP-44 for relay-bound ciphertext of JSON revision blobs.

## Reasoning

Separates concerns; matches master spec; avoids bespoke protocols.

## Trade-offs

Key loss = data loss. Rotation does not revoke copies already decrypted.

## Security implications

Requires review of nonce uniqueness, key versioning, and wrap construction. Never log keys. Index encryption if search index holds sensitive text.

## Reversibility

Medium — new vault version can introduce key version field in payload schema.