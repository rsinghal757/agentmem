import { describe, expect, test } from "bun:test";
import { buildNoteEditorInstanceKey } from "./note-editor-key";

describe("buildNoteEditorInstanceKey", () => {
  test("includes vault cache key and path so mode switches remount the editor", () => {
    expect(buildNoteEditorInstanceKey("hosted:user_1", "notes/a.md")).toBe(
      "hosted:user_1:notes/a.md",
    );
    expect(buildNoteEditorInstanceKey("local:user_1", "notes/a.md")).not.toBe(
      buildNoteEditorInstanceKey("hosted:user_1", "notes/a.md"),
    );
  });
});