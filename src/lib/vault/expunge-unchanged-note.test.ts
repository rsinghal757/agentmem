/**
 * Adoption rollback expunge must not destroy concurrently archived history
 * when the live head still matches what create-only import wrote.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import type { RevisionCapableVaultStorage } from "@/types/vault";

type ExpungeStorage = RevisionCapableVaultStorage & {
  writeCreateOnly: NonNullable<RevisionCapableVaultStorage["writeCreateOnly"]>;
  expungeUnchangedNote: NonNullable<
    RevisionCapableVaultStorage["expungeUnchangedNote"]
  >;
};

function backends(): Array<{ name: string; storage: () => ExpungeStorage }> {
  return [
    {
      name: "memory",
      storage: () => new InMemoryVaultStorage() as ExpungeStorage,
    },
    {
      name: "indexeddb",
      storage: () =>
        new IndexedDbVaultStorage(
          indexedDB,
          `agentmem-vault-expunge-${randomUUID()}`,
        ) as ExpungeStorage,
    },
  ];
}

for (const backend of backends()) {
  describe(`expungeUnchangedNote (${backend.name})`, () => {
    test("conflicts and keeps archived orphan revision when head still matches", async () => {
      const storage = backend.storage();
      const userId = `expunge-orphan-${randomUUID()}`;
      expect(await storage.writeCreateOnly(userId, "solo.md", "adoption-body")).toBe(
        "created",
      );
      const head = await storage.getNoteHead(userId, "solo.md");
      const raw = await storage.read(userId, "solo.md");
      const orphan = createNoteRevision({
        noteId: head!.noteId,
        path: "solo.md",
        markdown: "remote-orphan-branch",
        operation: "update",
        parentRevisionIds: [head!.currentRevisionId!],
      });
      await storage.storeOrphanRevision(userId, orphan);

      const outcome = await storage.expungeUnchangedNote(userId, "solo.md", {
        noteId: head!.noteId,
        revisionId: head!.currentRevisionId!,
        rawContent: raw!,
      });
      expect(outcome).toBe("conflict");
      expect(await storage.read(userId, "solo.md")).toBe("adoption-body");
      const history = await storage.listRevisions(userId, head!.noteId);
      expect(history.some((row) => row.revisionId === orphan.revisionId)).toBe(
        true,
      );
    });
  });
}
