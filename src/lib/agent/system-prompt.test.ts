import { describe, expect, it } from "bun:test";
import { buildVaultSystemPrompt } from "./system-prompt";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";

describe("buildVaultSystemPrompt", () => {
  it("uses coreContextOverride instead of reading storage", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write("u1", "_core.md", "SHOULD_NOT_APPEAR");

    const prompt = await buildVaultSystemPrompt("u1", storage, {
      coreContextOverride: "USER CORE FROM CLIENT",
    });

    expect(prompt).toContain("USER CORE FROM CLIENT");
    expect(prompt).not.toContain("SHOULD_NOT_APPEAR");
  });
});