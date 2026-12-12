import { strToU8, zipSync } from "fflate";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** Build a small Obsidian-like Markdown ZIP for import (step 3). */
export function writeSampleObsidianZip(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const zipBytes = zipSync({
    "ideas/smoke.md": strToU8(
      "---\ntitle: Smoke\ntags: [ideas]\n---\n\n# Smoke\n\nLinks [[other]] and talks about quantum notes.\n",
    ),
    "ideas/other.md": strToU8("# Other\n\nSibling note for graph edges.\n"),
    "journal/day-1.md": strToU8("# Day 1\n\nOffline editable journal entry.\n"),
  });
  const path = join(dir, "sample-obsidian-vault.zip");
  writeFileSync(path, zipBytes);
  return path;
}
