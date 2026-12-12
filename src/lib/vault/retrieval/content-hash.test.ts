import { describe, expect, test } from "bun:test";
import { hashVaultNoteContent } from "./content-hash";

describe("hashVaultNoteContent", () => {
  test("is deterministic and content-sensitive", () => {
    expect(hashVaultNoteContent("hello")).toBe(hashVaultNoteContent("hello"));
    expect(hashVaultNoteContent("hello")).not.toBe(hashVaultNoteContent("hallo"));
    expect(hashVaultNoteContent("")).toMatch(/^[0-9a-f]+$/);
  });
});
