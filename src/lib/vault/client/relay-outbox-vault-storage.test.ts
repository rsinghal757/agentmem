import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import { RelayOutboxVaultStorage } from "./relay-outbox-vault-storage";

describe("RelayOutboxVaultStorage forwarding", () => {
  test("getUnderlyingStorage reaches encrypted inner", () => {
    const session = new VaultKeySession(null);
    const idb = new InMemoryVaultStorage();
    const encrypted = new EncryptedVaultStorage(idb, buildVaultCryptoAccess(session));
    const wrapped = new RelayOutboxVaultStorage(encrypted);
    expect(wrapped.getUnderlyingStorage()).toBe(encrypted);
  });

  test("listWithUpdatedAt and getSearchIndex forward to inner", async () => {
    const inner = new InMemoryVaultStorage();
    const wrapped = new RelayOutboxVaultStorage(inner);
    await inner.write("u", "a.md", "body");
    const rows = await wrapped.listWithUpdatedAt("u");
    expect(rows.some((row) => row.path === "a.md")).toBe(true);
    const docs = await wrapped.getSearchIndex().listForUser("u");
    expect(docs.length).toBeGreaterThan(0);
  });

  test("delete tombstone links to captured head revision", async () => {
    const inner = new InMemoryVaultStorage();
    const wrapped = new RelayOutboxVaultStorage(inner);
    const userId = "u";
    await inner.write(userId, "d.md", "text");
    const head = await inner.getNoteHead(userId, "d.md");
    await wrapped.delete(userId, "d.md");
    const revisions = await inner.listRevisions(userId, head!.noteId);
    const tombstone = revisions.find((rev) => rev.operation === "delete");
    expect(tombstone?.parentRevisionIds[0]).toBe(head!.currentRevisionId!);
  });

  test("restoreRevision updates head to a new revision id", async () => {
    const inner = new InMemoryVaultStorage();
    const wrapped = new RelayOutboxVaultStorage(inner);
    const userId = "u";
    await inner.write(userId, "r.md", "v1");
    const head = await inner.getNoteHead(userId, "r.md");
    await inner.write(userId, "r.md", "v2");
    const historicId = head!.currentRevisionId!;
    const after = await wrapped.restoreRevision(userId, historicId);
    expect(after.currentRevisionId).not.toBe(historicId);
    const stored = await inner.getRevision(userId, after.currentRevisionId!);
    expect(stored?.revisionId).toBe(after.currentRevisionId!);
  });
});