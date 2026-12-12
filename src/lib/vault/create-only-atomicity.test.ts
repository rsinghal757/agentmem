/**
 * Permanent regressions for atomic create-only note creation:
 * - IndexedDB: collision leaves raw existing content untouched
 * - Memory helper: typed already_exists without overwrite
 * - UI components: offer Open existing note / Choose another name
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexedDB } from "fake-indexeddb";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { VaultNoteAlreadyExistsError } from "@/lib/vault/errors";
import { writeNoteCreateOnly } from "@/lib/vault/expected-revision-mutation";
import { readRawVaultBlob } from "@/lib/crypto/note-migration";

describe("atomic create-only note creation", () => {
  test("IndexedDB writeCreateOnly: collision leaves raw existing content untouched", async () => {
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    const userId = "create-only-idb";
    const path = "keep/original.md";
    const original = "ORIGINAL_CONTENT_MUST_SURVIVE_q9";

    await storage.write(userId, path, original);
    const beforeRaw = await readRawVaultBlob(storage, userId, path);
    expect(beforeRaw).toBe(original);

    const outcome = await storage.writeCreateOnly(
      userId,
      path,
      "SHOULD_NOT_OVERWRITE",
    );
    expect(outcome).toBe("already_exists");

    const afterRaw = await readRawVaultBlob(storage, userId, path);
    expect(afterRaw).toBe(original);
    expect(afterRaw).not.toContain("SHOULD_NOT_OVERWRITE");
    expect(await storage.read(userId, path)).toBe(original);

    // Fresh path still creates.
    expect(await storage.writeCreateOnly(userId, "fresh.md", "# fresh")).toBe(
      "created",
    );
    expect(await storage.read(userId, "fresh.md")).toBe("# fresh");
  });

  test("writeNoteCreateOnly helper throws VaultNoteAlreadyExistsError without overwrite", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "create-only-mem";
    await storage.write(userId, "note.md", "keep-me");

    await expect(
      writeNoteCreateOnly(storage, userId, "note.md", "clobber"),
    ).rejects.toBeInstanceOf(VaultNoteAlreadyExistsError);

    expect(await storage.read(userId, "note.md")).toBe("keep-me");
  });

  test("memory writeCreateOnly is atomic create-only", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "mem-create";
    await storage.write(userId, "a.md", "v1");
    expect(await storage.writeCreateOnly(userId, "a.md", "v2")).toBe(
      "already_exists",
    );
    expect(await storage.read(userId, "a.md")).toBe("v1");
    expect(await storage.writeCreateOnly(userId, "b.md", "new")).toBe("created");
  });
});

describe("UI create-note collision handling", () => {
  test("NoteRail and Desk offer Open existing note and Choose another name", () => {
    const root = join(import.meta.dir, "../../components/workspace");
    const noteRail = readFileSync(join(root, "NoteRail.tsx"), "utf8");
    const desk = readFileSync(join(root, "Desk.tsx"), "utf8");
    for (const source of [noteRail, desk]) {
      expect(source).toContain("Open existing note");
      expect(source).toContain("Choose another name");
      expect(source).toContain("note-create-open-existing");
      expect(source).toContain("note-create-choose-another");
      expect(source).toContain("collision");
    }
    const hook = readFileSync(
      join(import.meta.dir, "../../hooks/useCreateNote.ts"),
      "utf8",
    );
    expect(hook).toContain("createOnly: true");
    expect(hook).toContain("VaultNoteAlreadyExistsError");
  });

  test("VaultNoteAlreadyExistsError exposes typed already_exists / NOTE_ALREADY_EXISTS", () => {
    const err = new VaultNoteAlreadyExistsError("folder/note.md");
    expect(err.code).toBe("already_exists");
    expect(err.errorCode).toBe("NOTE_ALREADY_EXISTS");
    expect(err.path).toBe("folder/note.md");
  });
});
