import { describe, expect, test } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { importMarkdownIntoVault } from "@/lib/vault/client/import-markdown";
import { createStorageVaultMarkdownSource } from "@/lib/vault/client/vault-markdown-sources";
import { buildObsidianVaultZip } from "./export-vault-zip";
import {
  importMarkdownZipIntoVault,
  VaultImportValidationError,
} from "./import-zip";
import { AGENTMEM_EXPORT_MANIFEST_PATH } from "./limits";

const USER = "zip-roundtrip-user";

function zipEntries(entries: Record<string, string>): Uint8Array {
  const payload: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(entries)) {
    payload[path] = strToU8(content);
  }
  return zipSync(payload);
}

describe("Obsidian ZIP export/import", () => {
  test("round-trips vault markdown with folders and frontmatter", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write(
      USER,
      "concepts/alpha.md",
      "---\ntitle: Alpha\ntags: [a]\n---\nLinks [[beta]]",
    );
    await storage.write(USER, "concepts/beta.md", "# Beta body");

    const source = createStorageVaultMarkdownSource(USER, storage);
    const { zipBytes } = await buildObsidianVaultZip(source);

    const empty = new InMemoryVaultStorage();
    const result = await importMarkdownZipIntoVault(USER, empty, zipBytes);

    expect(result.imported).toBe(2);
    expect(await empty.read(USER, "concepts/alpha.md")).toContain("[[beta]]");
    expect(await empty.read(USER, "concepts/beta.md")).toBe("# Beta body");

    const unzipped = unzipSync(zipBytes);
    expect(unzipped[AGENTMEM_EXPORT_MANIFEST_PATH]).toBeDefined();
  });

  test("does not overwrite differing local notes on import", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "note.md", "local edits");

    const zipBytes = zipEntries({
      "note.md": "incoming",
    });

    const result = await importMarkdownZipIntoVault(USER, local, zipBytes);
    expect(result.conflicted).toBe(1);
    expect(await local.read(USER, "note.md")).toBe("local edits");
    expect(await local.read(USER, "note (hosted copy).md")).toBe("incoming");
  });

  test("rejects zip-slip paths", async () => {
    const local = new InMemoryVaultStorage();
    const zipBytes = zipEntries({
      "../evil.md": "nope",
    });

    await expect(importMarkdownZipIntoVault(USER, local, zipBytes)).rejects.toBeInstanceOf(
      VaultImportValidationError,
    );
  });

  test("shared import merge matches hosted-copy resolver", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "x.md", "local");

    const result = await importMarkdownIntoVault(USER, local, [
      { path: "x.md", content: "incoming" },
    ]);

    expect(result.conflicted).toBe(1);
    expect(await local.read(USER, "x (hosted copy).md")).toBe("incoming");
  });

  test("reports omitted paths when listed notes fail to read", async () => {
    const source = {
      listMarkdownPaths: async () => ["ok.md", "missing.md"],
      readContent: async (path: string) => (path === "ok.md" ? "content" : null),
    };
    const result = await buildObsidianVaultZip(source);
    expect(result.exportedCount).toBe(1);
    expect(result.omittedPaths).toEqual(["missing.md"]);
    const unzipped = unzipSync(result.zipBytes);
    expect(unzipped["ok.md"]).toBeDefined();
    expect(unzipped["missing.md"]).toBeUndefined();
  });
});