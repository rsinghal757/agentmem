import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import {
  createNoteRevision,
  findHeadRevision,
  headFromRevisionGraph,
  sortRevisionsByAncestry,
  sortRevisionsChronologically,
  validateLinearRevisionChain,
} from "./note-revision-engine";
import { InMemoryVaultStorage } from "./memory-storage";

const FIXED_TIME = 1_700_000_000_000;

describe("note-revision-engine", () => {
  test("validateLinearRevisionChain accepts a single-parent chain", () => {
    const create = createNoteRevision({
      noteId: "note-1",
      path: "a.md",
      markdown: "v1",
      operation: "create",
      parentRevisionIds: [],
      revisionId: "rev-1",
      timestamp: 1,
    });
    const update = createNoteRevision({
      noteId: "note-1",
      path: "a.md",
      markdown: "v2",
      operation: "update",
      parentRevisionIds: ["rev-1"],
      revisionId: "rev-2",
      timestamp: 2,
    });

    expect(validateLinearRevisionChain([create, update])).toBe(true);

    const orphan = createNoteRevision({
      noteId: "note-1",
      path: "a.md",
      markdown: "v3",
      operation: "update",
      parentRevisionIds: ["missing-parent"],
      revisionId: "rev-3",
      timestamp: 3,
    });
    expect(validateLinearRevisionChain([create, update, orphan])).toBe(false);
  });

  test("findHeadRevision prefers non-delete tips when multiple heads exist", () => {
    const tombstone = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "gone",
      operation: "delete",
      parentRevisionIds: ["create"],
      revisionId: "delete-rev",
      timestamp: 3,
    });
    const branch = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "restored",
      operation: "update",
      parentRevisionIds: ["create"],
      revisionId: "restore-rev",
      timestamp: 4,
    });
    const create = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "v1",
      operation: "create",
      parentRevisionIds: [],
      revisionId: "create",
      timestamp: 1,
    });

    expect(findHeadRevision([create, tombstone, branch])?.revisionId).toBe(
      "restore-rev",
    );
    const head = headFromRevisionGraph("user", "n", [create, tombstone, branch]);
    expect(head?.deleted).toBe(false);
    expect(head?.currentRevisionId).toBe("restore-rev");
  });

  test("validateLinearRevisionChain orders by ancestry when timestamps tie", () => {
    const create = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "a",
      operation: "create",
      parentRevisionIds: [],
      revisionId: "zzzz-child-wins-uuid-order",
      timestamp: FIXED_TIME,
    });
    const update = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "b",
      operation: "update",
      parentRevisionIds: ["zzzz-child-wins-uuid-order"],
      revisionId: "aaaa-parent-link",
      timestamp: FIXED_TIME,
    });

    expect(
      validateLinearRevisionChain(
        sortRevisionsChronologically([update, create]),
      ),
    ).toBe(true);
    expect(sortRevisionsByAncestry([update, create]).map((r) => r.revisionId)).toEqual([
      "zzzz-child-wins-uuid-order",
      "aaaa-parent-link",
    ]);
    expect(findHeadRevision([create, update])?.revisionId).toBe("aaaa-parent-link");
  });

  test("restore contract stays valid across many iterations at a fixed clock", async () => {
    const realNow = Date.now;
    Date.now = () => FIXED_TIME;
    try {
      for (let i = 0; i < 100; i += 1) {
        const storage = new InMemoryVaultStorage();
        const userId = `fixed-clock-${randomUUID()}-${i}`;
        await storage.write(userId, "restore.md", "version-one");
        const head = await storage.getNoteHead(userId, "restore.md");
        await storage.write(userId, "restore.md", "version-two");
        const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
          (r) => r.operation === "create",
        );
        await storage.restoreRevision(userId, createRevision!.revisionId);
        const after = await storage.listRevisions(userId, head!.noteId);
        expect(validateLinearRevisionChain(after)).toBe(true);
      }
    } finally {
      Date.now = realNow;
    }
  });
});