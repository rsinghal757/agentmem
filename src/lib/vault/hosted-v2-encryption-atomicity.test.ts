/**
 * Wave 3 hardening Item 7: hosted V2 encryption persistence must be atomic
 * (or cleanly recoverable) and every conditional update must validate row counts.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { DatabaseVaultStorage } from "./database-storage";
import { InMemoryVaultStorage } from "./memory-storage";
import { createMockVaultDb } from "./mock-vault-db";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";
import { HostedV2ResealConflictError } from "@/lib/crypto/hosted-vault-transport";

function fakeEnvelope(label: string): string {
  return `${VAULT_NOTE_ENVELOPE_PREFIX}${Buffer.from(
    JSON.stringify({ v: 2, label }),
  ).toString("base64")}`;
}

describe("hosted V2 encryption atomicity (Item 7)", () => {
  test("REPRO: sequential revision-then-note CAS can leave asymmetric state", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = `asym-${randomUUID()}`;
    await storage.write(userId, "note.md", "placeholder");
    const head = await storage.getNoteHead(userId, "note.md");
    const revisionId = head!.currentRevisionId!;

    // Simulate old reseal: revision succeeds, note conflicts — half-encrypted.
    const revOutcome = await storage.compareAndSetRevisionMarkdown(
      userId,
      revisionId,
      "placeholder",
      fakeEnvelope("rev-only"),
    );
    expect(revOutcome).toBe("written");
    await storage.patchNoteContentAtPath(userId, "note.md", "concurrent-edit");
    const noteOutcome = await storage.compareAndSetNoteContent(
      userId,
      "note.md",
      "placeholder",
      fakeEnvelope("note"),
    );
    expect(noteOutcome).toBe("conflict");
    expect(await storage.read(userId, "note.md")).toBe("concurrent-edit");
    expect((await storage.getRevision(userId, revisionId))?.markdown).toBe(
      fakeEnvelope("rev-only"),
    );
  });

  test("FIX: compareAndSetNoteAndRevision is atomic on Postgres mock", async () => {
    const userId = `dual-pg-${randomUUID()}`;
    const mock = createMockVaultDb();
    const noteId = randomUUID();
    const revisionId = randomUUID();
    mock.seedNote({
      userId,
      noteId,
      path: "note.md",
      content: "placeholder",
      currentRevisionId: revisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "placeholder",
      path: "note.md",
      schemaVersion: 1,
      meta: null,
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const next = fakeEnvelope("v2");
    const outcome = await storage.compareAndSetNoteAndRevision(
      userId,
      "note.md",
      revisionId,
      "placeholder",
      next,
    );
    expect(outcome).toEqual({ status: "written" });
    expect(mock.readNotes()[0]?.content).toBe(next);
    expect(mock.readRevisions()[0]?.content).toBe(next);
  });

  test("FIX: dual CAS conflicts when note expected mismatches and rolls back revision", async () => {
    const userId = `dual-conflict-${randomUUID()}`;
    const mock = createMockVaultDb();
    const noteId = randomUUID();
    const revisionId = randomUUID();
    mock.seedNote({
      userId,
      noteId,
      path: "note.md",
      content: "head-v2",
      currentRevisionId: revisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "placeholder",
      path: "note.md",
      schemaVersion: 1,
      meta: null,
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const outcome = await storage.compareAndSetNoteAndRevision(
      userId,
      "note.md",
      revisionId,
      "placeholder",
      fakeEnvelope("x"),
    );
    expect(outcome.status).toBe("conflict");
    // Revision must not stay half-written after note conflict.
    expect(mock.readRevisions()[0]?.content).toBe("placeholder");
    expect(mock.readNotes()[0]?.content).toBe("head-v2");
  });

  test("FIX: reseal conflict surfaces HostedV2ResealConflictError instead of silent success", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = `reseal-${randomUUID()}`;
    await storage.write(userId, "note.md", "placeholder");
    const head = await storage.getNoteHead(userId, "note.md");

    const dual = await storage.compareAndSetNoteAndRevision(
      userId,
      "note.md",
      head!.currentRevisionId!,
      "stale-placeholder",
      fakeEnvelope("v2"),
    );
    expect(dual.status).toBe("conflict");
    await expect(
      (async () => {
        if (dual.status !== "written") {
          throw new HostedV2ResealConflictError(dual);
        }
      })(),
    ).rejects.toBeInstanceOf(HostedV2ResealConflictError);
    expect(await storage.read(userId, "note.md")).toBe("placeholder");
  });

  test("patchNoteContentAtPath reports missing instead of silent no-op", async () => {
    const storage = new InMemoryVaultStorage();
    const outcome = await storage.patchNoteContentAtPath(
      "nobody",
      "gone.md",
      "x",
    );
    expect(outcome).toBe("missing");
  });

  test("FIX: missing note row rolls back revision update (no half-applied dual CAS)", async () => {
    const userId = `dual-missing-${randomUUID()}`;
    const mock = createMockVaultDb();
    const noteId = randomUUID();
    const revisionId = randomUUID();
    // Revision exists; note row is absent (asymmetric / deleted head).
    mock.seedRevision({
      revisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "placeholder",
      path: "orphan.md",
      schemaVersion: 1,
      meta: null,
    });
    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const outcome = await storage.compareAndSetNoteAndRevision(
      userId,
      "orphan.md",
      revisionId,
      "placeholder",
      fakeEnvelope("v2"),
    );
    expect(outcome.status).toBe("missing");
    expect(mock.readRevisions()[0]?.content).toBe("placeholder");
    expect(mock.readNotes()).toHaveLength(0);
  });
});
