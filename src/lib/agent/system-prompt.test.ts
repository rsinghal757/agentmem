import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { buildVaultSystemPrompt } from "./system-prompt";

describe("buildVaultSystemPrompt context gating", () => {
  it("does not inject vault core body when readScope is none", async () => {
    const userId = "prompt-scope-user";
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "_core.md", "SECRET_USER_CORE_PAYLOAD xyz");

    const prompt = await buildVaultSystemPrompt(userId, storage, {
      contextDisclosure: {
        includeCoreMemory: true,
        excludedPathPrefixes: [],
        showNotesUsedInTurn: true,
      },
      permissionPolicy: {
        readScope: { kind: "none" },
        allowCreate: true,
        allowUpdate: true,
        allowDelete: false,
        allowLink: true,
        requireApprovalForDelete: true,
        requireApprovalForWriteOnExisting: true,
        substantialNoteWordThreshold: 80,
        requireApprovalForLink: false,
        folderPermissions: [],
      },
    });

    expect(prompt).not.toContain("SECRET_USER_CORE_PAYLOAD");
    expect(prompt).toContain("excluded from this session");
  });
});