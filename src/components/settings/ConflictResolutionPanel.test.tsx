import { describe, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@/lib/vault/client/vault-mode-context", () => ({
  useVaultMode: () => ({ userId: null, mode: "hosted", vaultCacheKey: "" }),
}));

const { ConflictResolutionPanel } = await import("./ConflictResolutionPanel");

describe("ConflictResolutionPanel", () => {
  test("renders nothing without vault user context", () => {
    const html = renderToStaticMarkup(createElement(ConflictResolutionPanel));
    expect(html).toBe("");
  });
});