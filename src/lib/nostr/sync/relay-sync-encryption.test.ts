import { beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { encryptNoteContent } from "@/lib/crypto/note-envelope";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";
import {
  generateVaultKeyMaterial,
  wrapVaultKey,
} from "@/lib/crypto/vault-key";
import {
  writeVaultEncryptionEnabled,
  writeWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import { flushOutboxEntry } from "./outbox-engine";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import type { RelayPublisher } from "./relay-publisher";
import { assertRevisionSafeForRelayPublish } from "./relay-publish-guard";

const userId = "enc-sync-user";
const vaultId = "vault-enc";

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

async function lockedEncryptionSession() {
  const driver = memoryDriver();
  const material = generateVaultKeyMaterial();
  const record = await wrapVaultKey(material.vaultKey, "test-passphrase-long", {
    vaultId: material.vaultId,
    keyId: material.keyId,
    acknowledgedLockout: true,
  });
  writeWrappedVaultKey(driver, record);
  writeVaultEncryptionEnabled(driver, true);
  resetVaultKeySessionForTests(new VaultKeySession(driver));
}

describe("relay publish encryption guards", () => {
  beforeEach(async () => {
    await lockedEncryptionSession();
  });

  test("rejects publish while vault encryption session is locked", () => {
    const revision = createNoteRevision({
      noteId: "n",
      revisionId: "r",
      path: "x.md",
      markdown: "plaintext",
      operation: "update",
      parentRevisionIds: [],
    });
    expect(() => assertRevisionSafeForRelayPublish(revision)).toThrow(/vault_locked/);
  });

  test("rejects envelope-shaped revision bodies", async () => {
    resetVaultKeySessionForTests(new VaultKeySession(memoryDriver()));
    const envelope = await encryptNoteContent({
      vaultKey: new Uint8Array(32).fill(9),
      keyId: "test-key",
      userId,
      path: "secret.md",
      plaintext: "never-on-wire",
    });
    const revision = createNoteRevision({
      noteId: "n2",
      revisionId: "r2",
      path: "secret.md",
      markdown: envelope,
      operation: "update",
      parentRevisionIds: [],
    });
    expect(() => assertRevisionSafeForRelayPublish(revision)).toThrow(
      /encrypted_revision_requires_unlock/,
    );
  });

  test("flush outbox does not call publisher when guard fails", async () => {
    await lockedEncryptionSession();
    const revision = createNoteRevision({
      noteId: "n3",
      revisionId: randomUUID(),
      path: "locked.md",
      markdown: "plain",
      operation: "update",
      parentRevisionIds: [],
    });
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-enc-${randomUUID()}`);
    await outbox.enqueue({
      userId,
      revisionId: revision.revisionId,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { "ws://x": "pending" },
    });
    let published = false;
    const publisher: RelayPublisher = {
      async publish() {
        published = true;
        return [{ relayUrl: "ws://x", ok: true, message: "" }];
      },
      async queryEvents() {
        return [];
      },
      destroy() {},
    };
    const signer = new MemoryNostrSigner(generateSecretKey());
    const result = await flushOutboxEntry({
      outbox,
      publisher,
      signer,
      authorPubkeyHex: await signer.getPublicKey(),
      settings: { version: 1, syncEnabled: true, relayUrls: ["ws://x"] },
      userId,
      revision,
      vaultId,
    });
    expect(result.outcome).toBe("failed");
    expect(published).toBe(false);
  });
});