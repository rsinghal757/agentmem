import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { DatabaseVaultStorage } from "./database-storage";
import { createMockVaultDb } from "./mock-vault-db";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";
import { HostedPlaintextPurgeBlockedError } from "./hosted-seal-state";

function fakeEnvelope(label: string): string {
  return `${VAULT_NOTE_ENVELOPE_PREFIX}${Buffer.from(JSON.stringify({ label })).toString("base64")}`;
}

describe("DatabaseVaultStorage hosted sealing + purge", () => {
  test("compareAndSetNoteContent is atomic on content match", async () => {
    const userId = `cas-${randomUUID()}`;
    const mock = createMockVaultDb();
    mock.seedNote({
      userId,
      noteId: randomUUID(),
      path: "note.md",
      content: "plain-old",
      currentRevisionId: randomUUID(),
      title: "Secret title",
      tags: "a,b",
      searchBody: "secret",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const next = fakeEnvelope("sealed");
    const written = await storage.compareAndSetNoteContent(userId, "note.md", "plain-old", next);
    expect(written).toBe("written");
    const row = mock.readNotes()[0]!;
    expect(row.content).toBe(next);
    expect(row.title).toBeNull();
    expect(row.tags).toBeNull();
    expect(row.searchBody).toBeNull();
  });

  test("compareAndSetNoteContent conflicts when head changed concurrently", async () => {
    const userId = `cas-race-${randomUUID()}`;
    const mock = createMockVaultDb();
    mock.seedNote({
      userId,
      noteId: randomUUID(),
      path: "race.md",
      content: "v2",
      currentRevisionId: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const outcome = await storage.compareAndSetNoteContent(
      userId,
      "race.md",
      "v1",
      fakeEnvelope("x"),
    );
    expect(outcome).toBe("conflict");
  });

  test("purgePlaintextRevisionsForUser refuses while note heads remain unsealed", async () => {
    const userId = `purge-block-${randomUUID()}`;
    const mock = createMockVaultDb();
    const headRevisionId = randomUUID();
    mock.seedNote({
      userId,
      noteId: randomUUID(),
      path: "plain.md",
      content: "still-plain",
      currentRevisionId: headRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: headRevisionId,
      userId,
      noteId: randomUUID(),
      parentRevisionIds: "[]",
      operation: "create",
      content: "still-plain",
      path: "plain.md",
      schemaVersion: 1,
      meta: null,
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await expect(storage.purgePlaintextRevisionsForUser(userId)).rejects.toBeInstanceOf(
      HostedPlaintextPurgeBlockedError,
    );
  });
});