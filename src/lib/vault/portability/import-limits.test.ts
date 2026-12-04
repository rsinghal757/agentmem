import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  importMarkdownZipIntoVault,
  VaultImportValidationError,
} from "./import-zip";
import {
  VAULT_IMPORT_MAX_FILE_BYTES,
  VAULT_IMPORT_MAX_FILES,
} from "./limits";

const USER = "limits-user";

function buildZip(paths: string[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const path of paths) {
    entries[path] = strToU8("x");
  }
  return zipSync(entries);
}

describe("import limits", () => {
  test("rejects archives over file count limit", async () => {
    const paths = Array.from({ length: VAULT_IMPORT_MAX_FILES + 1 }, (_, index) => {
      return `note-${index}.md`;
    });
    const zipBytes = buildZip(paths);
    const storage = new InMemoryVaultStorage();

    await expect(importMarkdownZipIntoVault(USER, storage, zipBytes)).rejects.toBeInstanceOf(
      VaultImportValidationError,
    );
  });

  test("rejects single file over size limit", async () => {
    const big = "a".repeat(VAULT_IMPORT_MAX_FILE_BYTES + 1);
    const entries: Record<string, Uint8Array> = { "big.md": strToU8(big) };
    const zipBytes = zipSync(entries);
    const storage = new InMemoryVaultStorage();

    await expect(importMarkdownZipIntoVault(USER, storage, zipBytes)).rejects.toBeInstanceOf(
      VaultImportValidationError,
    );
  });
});