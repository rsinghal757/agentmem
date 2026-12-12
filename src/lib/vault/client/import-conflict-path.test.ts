import { afterEach, describe, expect, test } from "bun:test";
import { guaranteedUniqueConflictCopyPath } from "./import-conflict-path";

describe("guaranteedUniqueConflictCopyPath", () => {
  const originalRandomUuid = globalThis.crypto.randomUUID;
  const originalGetRandomValues = globalThis.crypto.getRandomValues;

  afterEach(() => {
    if (originalRandomUuid) {
      globalThis.crypto.randomUUID = originalRandomUuid;
    } else {
      delete (globalThis.crypto as { randomUUID?: () => string }).randomUUID;
    }
    globalThis.crypto.getRandomValues = originalGetRandomValues;
  });

  test("uses crypto.randomUUID when available", () => {
    globalThis.crypto.randomUUID = () => "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const path = guaranteedUniqueConflictCopyPath("ideas.md");
    expect(path).toBe("ideas (conflict aaaaaaaa).md");
  });

  test("falls back to getRandomValues when randomUUID is missing", () => {
    delete (globalThis.crypto as { randomUUID?: () => string }).randomUUID;
  globalThis.crypto.getRandomValues = (array: ArrayBufferView) => {
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let index = 0; index < view.length; index += 1) {
        view[index] = 0xab;
      }
      return array;
    };
    const path = guaranteedUniqueConflictCopyPath("ideas.md");
    expect(path.startsWith("ideas (conflict ")).toBe(true);
    expect(path.endsWith(").md")).toBe(true);
  });
});