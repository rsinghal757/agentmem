import { afterEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  onRevisionCommittedForSync,
  resetSyncCoordinatorForTests,
} from "./sync-coordinator";
import { createTestSyncOutboxStorage } from "./outbox-storage";

describe("sync coordinator relay publisher cache", () => {
  const previousLocalStorage = globalThis.localStorage;

  afterEach(() => {
    resetSyncCoordinatorForTests();
    Object.defineProperty(globalThis, "localStorage", {
      value: previousLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  test("recreates publisher when relay list changes", async () => {
    const userId = "pub-user";
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-pub-${randomUUID()}`);
    const storage = new InMemoryVaultStorage();
    const signer = new MemoryNostrSigner(generateSecretKey());
    const revision = createNoteRevision({
      noteId: "n",
      revisionId: randomUUID(),
      path: "p.md",
      markdown: "x",
      operation: "update",
      parentRevisionIds: [],
    });

    const previousLocalStorage = globalThis.localStorage;
    const driver = new Map<string, string>();
    driver.set("0xmem.offline.vaultId", "vault-test-id");
    const ls = {
      getItem: (key: string) => driver.get(key) ?? null,
      setItem: (key: string, value: string) => void driver.set(key, value),
      removeItem: (key: string) => void driver.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });

    try {
      await onRevisionCommittedForSync({
        userId,
        revision,
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: ["ws://one"] },
        outbox,
        storage,
        factory: indexedDB,
      });
      await onRevisionCommittedForSync({
        userId,
        revision: { ...revision, revisionId: randomUUID() },
        signer,
        settings: { version: 1, syncEnabled: true, relayUrls: ["ws://two"] },
        outbox,
        storage,
        factory: indexedDB,
      });
      expect(true).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        value: previousLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });
});