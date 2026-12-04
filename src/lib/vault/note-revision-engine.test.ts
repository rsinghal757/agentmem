import { describe, expect, test } from "bun:test";
import {
  createNoteRevision,
  sortRevisionsChronologically,
  validateLinearRevisionChain,
} from "./note-revision-engine";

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

  test("sortRevisionsChronologically is stable on timestamp ties", () => {
    const a = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "a",
      operation: "create",
      parentRevisionIds: [],
      revisionId: "bbbb",
      timestamp: 10,
    });
    const b = createNoteRevision({
      noteId: "n",
      path: "a.md",
      markdown: "b",
      operation: "create",
      parentRevisionIds: [],
      revisionId: "aaaa",
      timestamp: 10,
    });

    const sorted = sortRevisionsChronologically([b, a]);
    expect(sorted.map((r) => r.revisionId)).toEqual(["aaaa", "bbbb"]);
  });
});