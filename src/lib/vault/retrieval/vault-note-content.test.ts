import { describe, expect, test } from "bun:test";
import { deriveVaultNoteFields } from "./vault-derived-fields";
import {
  isVaultNoteContentMissing,
  isVaultSearchBodyBackfillMissing,
} from "./vault-note-content";

describe("vault note content helpers", () => {
  test("distinguishes missing notes from empty markdown", () => {
    expect(isVaultNoteContentMissing(null)).toBe(true);
    expect(isVaultNoteContentMissing("")).toBe(false);
  });

  test("treats empty search_body as backfill-complete", () => {
    expect(isVaultSearchBodyBackfillMissing(null)).toBe(true);
    expect(isVaultSearchBodyBackfillMissing(undefined)).toBe(true);
    expect(isVaultSearchBodyBackfillMissing("")).toBe(false);
  });

  test("deriveVaultNoteFields populates searchBody for empty markdown", () => {
    const derived = deriveVaultNoteFields("", {});
    expect(derived.searchBody).not.toBeNull();
    expect(isVaultSearchBodyBackfillMissing(derived.searchBody)).toBe(false);
    expect(derived.wordCount).toBe(0);
  });
});