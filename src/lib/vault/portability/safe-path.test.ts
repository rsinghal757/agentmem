import { describe, expect, test } from "bun:test";
import {
  isZipDirectoryEntry,
  shouldIgnoreImportArchiveEntry,
  validateImportEntryPath,
} from "./safe-path";

describe("validateImportEntryPath", () => {
  test("accepts relative markdown paths", () => {
    expect(validateImportEntryPath("notes/idea.md")).toEqual({
      ok: true,
      vaultPath: "notes/idea.md",
    });
  });

  test("normalizes separators and adds .md", () => {
    expect(validateImportEntryPath("notes\\todo")).toEqual({
      ok: true,
      vaultPath: "notes/todo.md",
    });
  });

  test("rejects path traversal", () => {
    expect(validateImportEntryPath("../secret.md").ok).toBe(false);
    expect(validateImportEntryPath("notes/../../x.md").ok).toBe(false);
  });

  test("rejects absolute paths", () => {
    expect(validateImportEntryPath("/etc/passwd.md").ok).toBe(false);
    expect(validateImportEntryPath("C:/notes/x.md").ok).toBe(false);
  });

  test("rejects non-markdown", () => {
    expect(validateImportEntryPath("notes/image.png").ok).toBe(false);
  });
});

describe("isZipDirectoryEntry", () => {
  test("detects trailing slash paths", () => {
    expect(isZipDirectoryEntry("notes/")).toBe(true);
    expect(isZipDirectoryEntry("notes/idea.md")).toBe(false);
  });
});

describe("shouldIgnoreImportArchiveEntry", () => {
  test("skips macOS and tool metadata folders", () => {
    expect(shouldIgnoreImportArchiveEntry("__MACOSX/foo")).toBe(true);
    expect(shouldIgnoreImportArchiveEntry(".agentmem/manifest.json")).toBe(true);
    expect(shouldIgnoreImportArchiveEntry("notes/idea.md")).toBe(false);
  });
});