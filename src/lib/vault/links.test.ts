import { describe, expect, test } from "bun:test";
import {
  activeVaultPathFromOfflineSearch,
  buildOfflineGraphHref,
  buildOfflineVaultHref,
  markdownWithWikiLinks,
} from "./links";

describe("offline vault links", () => {
  test("buildOfflineVaultHref encodes note paths", () => {
    expect(buildOfflineVaultHref("notes/100%.md")).toBe(
      "/offline?note=notes%2F100%25.md",
    );
  });

  test("buildOfflineGraphHref stays on the offline shell", () => {
    expect(buildOfflineGraphHref()).toBe("/offline?view=graph");
    expect(buildOfflineGraphHref({ focus: "concepts/alpha.md" })).toBe(
      "/offline?view=graph&focus=concepts%2Falpha.md",
    );
  });

  test("activeVaultPathFromOfflineSearch returns decoded param once", () => {
    const params = new URLSearchParams("note=notes%2F100%25.md");
    expect(activeVaultPathFromOfflineSearch(params)).toBe("notes/100%.md");
  });

  test("decodes encoded spaces once via URLSearchParams", () => {
    const params = new URLSearchParams("note=encoded%20name.md");
    expect(activeVaultPathFromOfflineSearch(params)).toBe("encoded name.md");
  });

  test("markdownWithWikiLinks uses injected href builder for offline mode", () => {
    const paths = ["notes/alpha.md", "notes/beta.md"];
    const rewritten = markdownWithWikiLinks("See [[alpha]] and [[beta]]", paths, buildOfflineVaultHref);
    expect(rewritten).toContain("](/offline?note=notes%2Falpha.md)");
    expect(rewritten).toContain("](/offline?note=notes%2Fbeta.md)");
    expect(rewritten).not.toContain("/vault/");
  });

  test("preserves literal percent sequences in filenames", () => {
    const params = new URLSearchParams({ note: "100%.md" });
    expect(activeVaultPathFromOfflineSearch(params)).toBe("100%.md");

    const literal = new URLSearchParams();
    literal.set("note", "encoded%20name.md");
    expect(activeVaultPathFromOfflineSearch(literal)).toBe("encoded%20name.md");
  });
});