import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { reconstructPendingWriteApprovalsFromMessages } from "./reconstruct-pending-write-approvals";

describe("reconstructPendingWriteApprovalsFromMessages", () => {
  it("rebuilds pending overwrite cards from input-available vault_write parts", async () => {
    const userId = "reload-user";
    const threadId = "thread-reload";
    const storage = new InMemoryVaultStorage();
    const substantial = "one two three four five six seven eight";
    await storage.write(userId, "note.md", substantial);

    const messages: UIMessage[] = [
      {
        id: "assistant-pending",
        role: "assistant",
        parts: [
          {
            type: "tool-vault_write",
            toolCallId: "write-reload",
            state: "input-available",
            input: { path: "note.md", content: "# replaced\n", reason: "update" },
          },
        ],
      },
    ];

    const restored = await reconstructPendingWriteApprovalsFromMessages({
      messages,
      threadId,
      userId,
      policy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        requireApprovalForWriteOnExisting: true,
        substantialNoteWordThreshold: 5,
      },
      storage,
    });

    expect(restored).toHaveLength(1);
    expect(restored[0]?.toolCallId).toBe("write-reload");
    expect(restored[0]?.threadId).toBe(threadId);
    expect(restored[0]?.previousContent).toContain("one two");
    expect(restored[0]?.nextContent).toBe("# replaced\n");
    expect(restored[0]?.originVaultMode).toBeNull();
  });
});