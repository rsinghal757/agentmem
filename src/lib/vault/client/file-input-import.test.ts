import { describe, expect, test } from "bun:test";
import { runFileInputImport } from "./file-input-import";

/** Mimics a browser input whose live FileList empties when `value` is reset. */
function createFileInput(files: File[]) {
  const live = [...files];
  const input = {
    files: live as unknown as FileList,
    get value() {
      return "x";
    },
    set value(next: string) {
      if (next === "") {
        live.length = 0;
      }
    },
  };
  return { input, live };
}

describe("runFileInputImport", () => {
  test("imports every file even though resetting the input empties the FileList", async () => {
    const files = [
      new File(["a"], "a.md"),
      new File(["b"], "b.md"),
      new File(["c"], "c.md"),
    ];
    const { input, live } = createFileInput(files);
    const seen: string[] = [];

    await runFileInputImport(input, async (snapshot) => {
      for (const file of snapshot) {
        await Promise.resolve();
        // Input must not be reset until the import has completed.
        expect(live.length).toBe(3);
        seen.push(file.name);
      }
    });

    expect(seen).toEqual(["a.md", "b.md", "c.md"]);
    expect(live.length).toBe(0);
  });

  test("resets the input even when the import throws", async () => {
    const { input, live } = createFileInput([new File(["a"], "a.md")]);
    await expect(
      runFileInputImport(input, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(live.length).toBe(0);
  });

  test("skips the handler when no files are selected", async () => {
    let called = false;
    await runFileInputImport({ files: null, value: "x" }, async () => {
      called = true;
    });
    expect(called).toBe(false);
  });
});
