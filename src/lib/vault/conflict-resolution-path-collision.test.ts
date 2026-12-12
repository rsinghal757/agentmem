import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  hostedCopyConflictPathWithHashSuffix,
  hostedCopyConflictPathWithIndex,
  shortContentHash,
} from "@/lib/vault/client/import-conflict-path";
import { ingestRemoteRevision, payloadToNoteRevision } from "@/lib/nostr/sync/inbox-ingest";
import { resolvePathCollision } from "@/lib/vault/conflict-resolution";

async function exhaustHostedCopyPaths(
  storage: IndexedDbVaultStorage,
  userId: string,
  path: string,
): Promise<void> {
  for (let index = 1; index <= 50; index += 1) {
    await storage.write(
      userId,
      hostedCopyConflictPathWithIndex(path, index),
      `occupant-${index}`,
    );
  }
  const hash = await shortContentHash("precious local draft");
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const suffix = attempt === 0 ? hash : `${hash}-${attempt}`;
    await storage.write(
      userId,
      hostedCopyConflictPathWithHashSuffix(path, suffix),
      `hash-occupant-${attempt}`,
    );
  }
}

describe("resolvePathCollision accept_remote", () => {
  const userId = "collision-user";

  test("does not delete local note when conflict paths are exhausted", async () => {
    const storage = new IndexedDbVaultStorage(indexedDB, `collision-${randomUUID()}`);
    const path = "notes/shared.md";
    await storage.write(userId, path, "precious local draft");
    await exhaustHostedCopyPaths(storage, userId, path);

    const remote = payloadToNoteRevision({
      noteId: randomUUID(),
      revisionId: randomUUID(),
      parentRevisionIds: [],
      operation: "create",
      path,
      markdown: "remote wins",
      timestamp: new Date().toISOString(),
    });
    expect(await ingestRemoteRevision(storage, userId, remote)).toBe("stored");

    await resolvePathCollision(storage, userId, {
      path,
      orphanNoteId: remote.noteId,
      orphanRevisionId: remote.revisionId,
      kind: "accept_remote",
    });

    expect(await storage.read(userId, path)).toBe("remote wins");
    const paths = await storage.list(userId, "notes", true);
  const fallback = paths.find(
      (entry) => entry !== path && entry.includes("shared") && entry.endsWith(".md"),
    );
    expect(fallback).toBeDefined();
    expect(await storage.read(userId, fallback!)).toBe("precious local draft");
  });
});