import { describe, expect, test } from "bun:test";
import { assertRevisionEventOpaque } from "./event-builder";

describe("assertRevisionEventOpaque", () => {
  test("does not treat short ciphertext bodies as tag leaks", () => {
    const event = {
      content: "abc",
      tags: [["d", "0xmem:v1:revision:r1"]],
    };
    expect(() => assertRevisionEventOpaque(event, ["abc"])).not.toThrow();
  });

  test("still rejects path leaks in tags", () => {
    const event = {
      content: "ciphertext",
      tags: [["d", "0xmem:v1:revision:secrets/private.md"]],
    };
    expect(() => assertRevisionEventOpaque(event, ["secrets/private.md"])).toThrow(
      /plaintext_leak_in_tags/,
    );
  });
});