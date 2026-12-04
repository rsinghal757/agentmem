import { describe, expect, test, beforeEach } from "bun:test";
import { randomUUID } from "crypto";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import { validateLinearRevisionChain } from "./note-revision-engine";

export function describeRevisionVaultStorageContract(
  implementationName: string,
  createStorage: () => RevisionCapableVaultStorage,
  options?: { beforeEachSetup?: (storage: RevisionCapableVaultStorage) => void | Promise<void> },
): void {
  describe(`${implementationName} revision + stable identity contract`, () => {
    let storage: RevisionCapableVaultStorage;
    let userId: string;

    beforeEach(async () => {
      userId = `revision-contract-${randomUUID()}`;
      storage = createStorage();
      await options?.beforeEachSetup?.(storage);
    });

    test("assigns stable noteId on create and records create revision", async () => {
      await storage.write(userId, "alpha.md", "# Alpha v1");
      const head = await storage.getNoteHead(userId, "alpha.md");
      expect(head).not.toBeNull();
      expect(head!.noteId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      const revisions = await storage.listRevisions(userId, head!.noteId);
      expect(revisions).toHaveLength(1);
      expect(revisions[0]!.operation).toBe("create");
      expect(revisions[0]!.parentRevisionIds).toEqual([]);
      expect(validateLinearRevisionChain(revisions)).toBe(true);
    });

    test("preserves noteId across rename/move", async () => {
      await storage.write(userId, "draft.md", "draft content");
      const before = await storage.getNoteHead(userId, "draft.md");
      const moved = await storage.moveNote(userId, "draft.md", "published/final.md");

      expect(moved.noteId).toBe(before!.noteId);
      expect(await storage.read(userId, "draft.md")).toBeNull();
      expect(await storage.read(userId, "published/final.md")).toBe("draft content");

      const byId = await storage.getNoteHeadById(userId, before!.noteId);
      expect(byId?.path).toBe("published/final.md");

      const revisions = await storage.listRevisions(userId, before!.noteId);
      expect(revisions.some((r) => r.operation === "move")).toBe(true);
    });

    test("update revisions chain through parentRevisionIds", async () => {
      await storage.write(userId, "chain.md", "v1");
      const head1 = await storage.getNoteHead(userId, "chain.md");
      await storage.write(userId, "chain.md", "v2");
      const head2 = await storage.getNoteHead(userId, "chain.md");

      expect(head2!.noteId).toBe(head1!.noteId);
      expect(head2!.currentRevisionId).not.toBe(head1!.currentRevisionId);

      const revisions = await storage.listRevisions(userId, head1!.noteId);
      expect(revisions).toHaveLength(2);
      const updateRevision = revisions.find((r) => r.operation === "update");
      expect(head1!.currentRevisionId).not.toBeNull();
      expect(updateRevision?.parentRevisionIds).toEqual([head1!.currentRevisionId!]);
      expect(validateLinearRevisionChain(revisions)).toBe(true);
    });

    test("restoreRevision creates a new head from historical markdown", async () => {
      await storage.write(userId, "restore.md", "version-one");
      const head1 = await storage.getNoteHead(userId, "restore.md");
      await storage.write(userId, "restore.md", "version-two");

      const history = await storage.listRevisions(userId, head1!.noteId);
      const createRevision = history.find((r) => r.operation === "create");
      expect(createRevision).toBeDefined();

      const restored = await storage.restoreRevision(userId, createRevision!.revisionId);
      expect(restored.noteId).toBe(head1!.noteId);
      expect(await storage.read(userId, "restore.md")).toBe("version-one");

      const after = await storage.listRevisions(userId, head1!.noteId);
      expect(after.length).toBeGreaterThan(2);
      expect(validateLinearRevisionChain(after)).toBe(true);
    });

    test("delete records tombstone revision while hiding note from list", async () => {
      await storage.write(userId, "gone.md", "bye");
      const head = await storage.getNoteHead(userId, "gone.md");
      await storage.delete(userId, "gone.md");

      expect(await storage.read(userId, "gone.md")).toBeNull();
      expect(await storage.list(userId, "", true)).not.toContain("gone.md");

      const byId = await storage.getNoteHeadById(userId, head!.noteId);
      expect(byId?.deleted).toBe(true);

      const revisions = await storage.listRevisions(userId, head!.noteId);
      expect(revisions.some((r) => r.operation === "delete")).toBe(true);
    });
  });
}