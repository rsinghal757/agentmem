import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  hostedCopyConflictPath,
  hostedCopyConflictPathWithIndex,
  resolveHostedCopyDestination,
  shortContentHash,
} from "./import-conflict-path";
import { importHostedVaultIntoLocal, type HostedVaultReader } from "./import-from-hosted";

const USER = "import-test-user";

describe("hosted copy conflict paths", () => {
  test("builds sibling markdown path", () => {
    expect(hostedCopyConflictPath("notes/idea.md")).toBe("notes/idea (hosted copy).md");
  });
});

describe("importHostedVaultIntoLocal", () => {
  test("imports only paths missing locally", async () => {
    const local = new InMemoryVaultStorage();
    const hosted: HostedVaultReader = {
      listMarkdownPaths: async () => ["a.md", "b.md"],
      readContent: async (path) => (path === "a.md" ? "hosted a" : "hosted b"),
    };

    await local.write(USER, "a.md", "local a");

    const result = await importHostedVaultIntoLocal(USER, local, hosted);

    expect(result).toEqual({ imported: 1, skipped: 0, conflicted: 1, unresolved: 0 });
    expect(await local.read(USER, "a.md")).toBe("local a");
    expect(await local.read(USER, "b.md")).toBe("hosted b");
    expect(await local.read(USER, "a (hosted copy).md")).toBe("hosted a");
  });

  test("skips identical local copies", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "same.md", "content");

    const hosted: HostedVaultReader = {
      listMarkdownPaths: async () => ["same.md"],
      readContent: async () => "content",
    };

    const result = await importHostedVaultIntoLocal(USER, local, hosted);
    expect(result).toEqual({ imported: 0, skipped: 1, conflicted: 0, unresolved: 0 });
  });

  test("never overwrites differing local content", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "note.md", "my local edits");

    const hosted: HostedVaultReader = {
      listMarkdownPaths: async () => ["note.md"],
      readContent: async () => "server version",
    };

    await importHostedVaultIntoLocal(USER, local, hosted);

    expect(await local.read(USER, "note.md")).toBe("my local edits");
    expect(await local.read(USER, "note (hosted copy).md")).toBe("server version");
  });

  test("second import does not destroy local edits on conflict path reuse", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "note.md", "local v2");

    const hosted: HostedVaultReader = {
      listMarkdownPaths: async () => ["note.md"],
      readContent: async () => "server v3",
    };

    const first = await importHostedVaultIntoLocal(USER, local, hosted);
    expect(first.conflicted).toBe(1);

    await local.write(USER, "note (hosted copy).md", "edited hosted copy locally");

    const second = await importHostedVaultIntoLocal(USER, local, hosted);
    expect(second.conflicted).toBe(1);
    expect(await local.read(USER, "note.md")).toBe("local v2");
    expect(await local.read(USER, "note (hosted copy).md")).toBe("edited hosted copy locally");
    expect(await local.read(USER, "note (hosted copy 2).md")).toBe("server v3");
  });

  test("uses hash suffix when numbered hosted-copy slots are full", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "note.md", "local primary");

    for (let index = 1; index <= 50; index += 1) {
      const path = hostedCopyConflictPathWithIndex("note.md", index);
      await local.write(USER, path, `local slot ${index}`);
    }

    const hostedBody = "hosted-after-slots-full";
    const hosted: HostedVaultReader = {
      listMarkdownPaths: async () => ["note.md"],
      readContent: async () => hostedBody,
    };

    const beforeConflictSlot = await local.read(
      USER,
      hostedCopyConflictPathWithIndex("note.md", 50),
    );

    const result = await importHostedVaultIntoLocal(USER, local, hosted);

    expect(result.conflicted).toBe(1);
    expect(result.unresolved).toBe(0);
    expect(await local.read(USER, "note.md")).toBe("local primary");
    expect(
      await local.read(USER, hostedCopyConflictPathWithIndex("note.md", 50)),
    ).toBe(beforeConflictSlot);

    const hash = await shortContentHash(hostedBody);
    expect(await local.read(USER, `note (hosted copy ${hash}).md`)).toBe(hostedBody);
  });
});

describe("resolveHostedCopyDestination", () => {
  test("reuses path when conflict file already matches hosted body", async () => {
    const local = new InMemoryVaultStorage();
    await local.write(USER, "x (hosted copy).md", "hosted");

    const resolution = await resolveHostedCopyDestination(local, USER, "x.md", "hosted");
    expect(resolution).toEqual({ action: "skip", reason: "already_imported" });
  });
});