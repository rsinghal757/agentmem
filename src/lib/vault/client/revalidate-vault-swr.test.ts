import { describe, expect, test } from "bun:test";
import { isVaultListSwrKey, vaultFileSwrKey } from "./revalidate-vault-swr";

describe("isVaultListSwrKey", () => {
  const cacheKey = "local:user_abc";

  test("matches vault file list keys", () => {
    expect(isVaultListSwrKey(["vault-files", cacheKey, "", true], cacheKey)).toBe(true);
  });

  test("matches recent and graph keys", () => {
    expect(isVaultListSwrKey(["vault-recent", cacheKey, 8], cacheKey)).toBe(true);
    expect(isVaultListSwrKey(["vault-graph", cacheKey], cacheKey)).toBe(true);
  });

  test("ignores other cache segments and single-note reads", () => {
    expect(isVaultListSwrKey(["vault-files", "local:other", "", true], cacheKey)).toBe(false);
    expect(isVaultListSwrKey(["vault-file", cacheKey, "note.md"], cacheKey)).toBe(false);
    expect(isVaultListSwrKey("vault-files", cacheKey)).toBe(false);
  });
});

describe("vaultFileSwrKey", () => {
  test("normalizes markdown paths for useVaultFile", () => {
    expect(vaultFileSwrKey("local:user", "concepts/foo.md")).toEqual([
      "vault-file",
      "local:user",
      "concepts/foo.md",
    ]);
  });
});