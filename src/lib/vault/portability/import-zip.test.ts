import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  createZipImportEntryFilter,
  importMarkdownZipIntoVault,
  VaultImportValidationError,
} from "./import-zip";
import { VAULT_IMPORT_MAX_FILE_BYTES, VAULT_IMPORT_MAX_TOTAL_BYTES } from "./limits";

const USER = "zip-filter-user";

describe("ZIP import filter", () => {
  test("rejects oversize entries using originalSize before decompression", () => {
    const filter = createZipImportEntryFilter();
    expect(() =>
      filter({
        name: "huge.md",
        originalSize: VAULT_IMPORT_MAX_FILE_BYTES + 1,
      }),
    ).toThrow(VaultImportValidationError);
  });

  test("rejects total uncompressed size using headers before decompression", () => {
    const filter = createZipImportEntryFilter();
    const perFile = 2 * 1024 * 1024;
    const fillCount = Math.floor(VAULT_IMPORT_MAX_TOTAL_BYTES / perFile);
    for (let index = 0; index < fillCount; index += 1) {
      expect(filter({ name: `note-${index}.md`, originalSize: perFile })).toBe(true);
    }
    expect(() => filter({ name: "one-more.md", originalSize: 1 })).toThrow(
      VaultImportValidationError,
    );
  });

  test("skips directory entries without creating spurious notes", async () => {
    const zipBytes = zipSync({
      "notes/": new Uint8Array(0),
      "notes/real.md": strToU8("# Hello"),
    });
    const storage = new InMemoryVaultStorage();
    const result = await importMarkdownZipIntoVault(USER, storage, zipBytes);
    expect(result.imported).toBe(1);
    expect(await storage.read(USER, "notes.md")).toBeNull();
    expect(await storage.read(USER, "notes/real.md")).toBe("# Hello");
  });

  test("does not decompress ignored non-markdown entries beyond filter skip", async () => {
    const zipBytes = zipSync({
      "attach/large.bin": strToU8("x".repeat(1024)),
      "note.md": strToU8("ok"),
    });
    const storage = new InMemoryVaultStorage();
    const result = await importMarkdownZipIntoVault(USER, storage, zipBytes);
    expect(result.imported).toBe(1);
  });
});