import { describe, expect, test } from "bun:test";
import { enrichHostedRecentNotes } from "./hosted-recent-notes";

describe("enrichHostedRecentNotes", () => {
  test("encrypted wire rows avoid parsing ciphertext when locked", async () => {
    const notes = await enrichHostedRecentNotes(
      [
        {
          path: "secret/enc.md",
          updatedAt: "2026-01-01T00:00:00.000Z",
          encrypted: true,
        },
      ],
      {
        vaultUnlocked: false,
        readDecrypted: async () => {
          throw new Error("should not read ciphertext when locked");
        },
      },
    );
    expect(notes[0]?.title).toBe("enc");
    expect(notes[0]?.excerpt).toBe("");
    expect(notes[0]?.wordCount).toBe(0);
  });

  test("encrypted wire rows use decrypted read when unlocked", async () => {
    const notes = await enrichHostedRecentNotes(
      [
        {
          path: "notes/topic.md",
          updatedAt: "2026-01-01T00:00:00.000Z",
          encrypted: true,
        },
      ],
      {
        vaultUnlocked: true,
        readDecrypted: async () => ({
          path: "notes/topic.md",
          content: "---\ntitle: Real Title\n---\n\nHello world content",
          frontmatter: {
            title: "Real Title",
            tags: ["x"],
            type: "concept",
            created: "2026-01-01T00:00:00.000Z",
            updated: "2026-01-01T00:00:00.000Z",
          },
          wordCount: 3,
        }),
      },
    );
    expect(notes[0]?.title).toBe("Real Title");
    expect(notes[0]?.tags).toEqual(["x"]);
    expect(notes[0]?.excerpt).toContain("Hello");
    expect(notes[0]?.excerpt).not.toContain("Real Title");
    expect(notes[0]?.wordCount).toBe(3);
  });
});