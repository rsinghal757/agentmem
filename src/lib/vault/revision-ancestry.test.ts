import { describe, expect, test } from "bun:test";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { revisionInAncestry, parentMapForRevisions } from "@/lib/vault/revision-ancestry";

describe("revisionInAncestry multi-parent", () => {
  test("merge parents resolve archived branches", () => {
    const create = createNoteRevision({
      noteId: "n",
      revisionId: "r0",
      path: "a.md",
      markdown: "c",
      operation: "create",
      parentRevisionIds: [],
    });
    const a = createNoteRevision({
      noteId: "n",
      revisionId: "ra",
      path: "a.md",
      markdown: "a",
      operation: "update",
      parentRevisionIds: ["r0"],
    });
    const b = createNoteRevision({
      noteId: "n",
      revisionId: "rb",
      path: "a.md",
      markdown: "b",
      operation: "update",
      parentRevisionIds: ["r0"],
    });
    const merge = createNoteRevision({
      noteId: "n",
      revisionId: "rm",
      path: "a.md",
      markdown: "m",
      operation: "merge",
      parentRevisionIds: ["ra", "rb"],
    });
    const parents = parentMapForRevisions([create, a, b, merge]);
    expect(revisionInAncestry(parents, "rm", "rb")).toBe(true);
    expect(revisionInAncestry(parents, "rm", "ra")).toBe(true);
    expect(revisionInAncestry(parents, "ra", "rb")).toBe(false);
  });
});