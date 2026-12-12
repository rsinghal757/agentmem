/**
 * Wave 3 hardening Item 4: content + revision metadata must be read atomically.
 *
 * REPRO: separate sequential `read` then `getNoteHead` (distinct IndexedDB txs /
 * SQL statements) can tear under a concurrent write — content from rev N with
 * currentRevisionId from rev N+1. Permanent regressions lock the snapshot path.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { DatabaseVaultStorage } from "./database-storage";
import { InMemoryVaultStorage } from "./memory-storage";
import { createMockVaultDb } from "./mock-vault-db";
import {
  readContentThenHeadTorn,
  readVaultNoteSnapshot,
} from "./note-snapshot";
import { executeVaultRead } from "./vault-tool-executors";
import type { RevisionCapableVaultStorage } from "@/types/vault";

describe("atomic note content + revision snapshot (Item 4)", () => {
  describe("REPRO: sequential read + getNoteHead can tear", () => {
    test("IndexedDB: yield between read and getNoteHead observes torn pair", async () => {
      const userId = `tear-idb-${randomUUID()}`;
      const storage = new IndexedDbVaultStorage(
        indexedDB,
        `tear-idb-${randomUUID()}`,
      );
      await storage.write(userId, "note.md", "content-v1");
      const head1 = await storage.getNoteHead(userId, "note.md");
      expect(head1?.currentRevisionId).toBeTruthy();

      let releaseGate: (() => void) | undefined;
      const waitGate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });

      const originalRead = storage.read.bind(storage);
      storage.read = async (uid, path) => {
        const content = await originalRead(uid, path);
        await waitGate;
        return content;
      };

      const tornPromise = readContentThenHeadTorn(storage, userId, "note.md");
      // Concurrent write while the first read is held.
      await storage.write(userId, "note.md", "content-v2");
      releaseGate?.();
      const torn = await tornPromise;
      expect(torn).not.toBeNull();
      // Classic tear: stale content with the newer revision id.
      expect(torn!.content).toBe("content-v1");
      expect(torn!.currentRevisionId).not.toBe(head1!.currentRevisionId);
      const head2 = await storage.getNoteHead(userId, "note.md");
      expect(torn!.currentRevisionId).toBe(head2!.currentRevisionId);
    });

    test("Postgres mock: sequential content then head queries can tear", async () => {
      const userId = `tear-pg-${randomUUID()}`;
      const mock = createMockVaultDb();
      const noteId = randomUUID();
      const rev1 = randomUUID();
      const rev2 = randomUUID();
      mock.seedNote({
        userId,
        noteId,
        path: "note.md",
        content: "content-v1",
        currentRevisionId: rev1,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const storage = new DatabaseVaultStorage(async () => mock.db as never);

      // Simulate the old API composition against live rows that mutate mid-flight.
      const content = await storage.read(userId, "note.md");
      const live = mock.readNotes().find((n) => n.path === "note.md")!;
      live.content = "content-v2";
      live.currentRevisionId = rev2;
      live.updatedAt = new Date();
      const head = await storage.getNoteHead(userId, "note.md");
      expect(content).toBe("content-v1");
      expect(head?.currentRevisionId).toBe(rev2);
      // Torn pair: content from rev1, head from rev2.
      expect(content).not.toBe(live.content);
    });
  });

  describe("FIX: readNoteSnapshot is atomic", () => {
    test("IndexedDB snapshot stays consistent across concurrent write", async () => {
      const userId = `snap-idb-${randomUUID()}`;
      const storage = new IndexedDbVaultStorage(
        indexedDB,
        `snap-idb-${randomUUID()}`,
      );
      await storage.write(userId, "note.md", "content-v1");
      const before = await storage.readNoteSnapshot!(userId, "note.md");
      expect(before?.content).toBe("content-v1");

      let releaseGate: (() => void) | undefined;
      const waitGate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      const originalGetRecord = (
        storage as unknown as {
          getRecord: (
            userId: string,
            path: string,
          ) => Promise<unknown>;
        }
      ).getRecord.bind(storage);
      (
        storage as unknown as {
          getRecord: (
            userId: string,
            path: string,
          ) => Promise<unknown>;
        }
      ).getRecord = async (uid, path) => {
        const record = await originalGetRecord(uid, path);
        await waitGate;
        return record;
      };

      // Snapshot begins; concurrent writer commits; gate releases after write.
      // Because getRecord uses a single transaction that already fetched the row,
      // the snapshot must still match the pre-write revision (or the post-write
      // one entirely) — never a mix. We release the gate only after write completes
      // so the in-flight getRecord returns the row it already loaded.
      const snapPromise = storage.readNoteSnapshot!(userId, "note.md");
      await storage.write(userId, "note.md", "content-v2");
      releaseGate?.();
      const snap = await snapPromise;
      expect(snap).not.toBeNull();
      // Content and revision id must agree with one coherent revision.
      if (snap!.content === "content-v1") {
        expect(snap!.currentRevisionId).toBe(before!.currentRevisionId);
      } else {
        expect(snap!.content).toBe("content-v2");
        expect(snap!.currentRevisionId).not.toBe(before!.currentRevisionId);
      }
    });

    test("Postgres mock snapshot returns content and head from one SELECT", async () => {
      const userId = `snap-pg-${randomUUID()}`;
      const mock = createMockVaultDb();
      const noteId = randomUUID();
      const rev1 = randomUUID();
      mock.seedNote({
        userId,
        noteId,
        path: "note.md",
        content: "content-v1",
        currentRevisionId: rev1,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
      const storage = new DatabaseVaultStorage(async () => mock.db as never);
      const snap = await storage.readNoteSnapshot!(userId, "note.md");
      expect(snap).toEqual({
        content: "content-v1",
        noteId,
        currentRevisionId: rev1,
        createdAt: Date.parse("2026-01-01T00:00:00Z"),
        updatedAt: Date.parse("2026-01-01T00:00:00Z"),
        path: "note.md",
      });
    });

    test("InMemory snapshot + executeVaultRead use coherent revision metadata", async () => {
      const userId = `snap-mem-${randomUUID()}`;
      const storage: RevisionCapableVaultStorage = new InMemoryVaultStorage();
      await storage.write(userId, "note.md", "hello");
      const snap = await readVaultNoteSnapshot(storage, userId, "note.md");
      expect(snap?.content).toBe("hello");
      expect(snap?.currentRevisionId).toBeTruthy();

      const read = await executeVaultRead(userId, storage, "note.md");
      expect(read.found).toBe(true);
      if (read.found) {
        expect(read.content).toBe(snap!.content);
        expect(read.currentRevisionId).toBe(snap!.currentRevisionId);
        expect(read.noteId).toBe(snap!.noteId);
      }
    });
  });
});
