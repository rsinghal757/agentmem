import { describe, expect, it } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createClientVaultToolOnToolCall } from "./client-vault-tool-handler";

describe("createClientVaultToolOnToolCall", () => {
  it("executes vault_read against client storage and returns output", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);

    const userId = "client-handler-user";
    await storage.write(userId, "note.md", "# Hi\n");

    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      userId,
      vaultCacheKey: "local:test",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-1",
        toolName: "vault_read",
        input: { path: "note.md" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toEqual(
      expect.objectContaining({
        tool: "vault_read",
        toolCallId: "call-1",
        output: expect.objectContaining({ found: true }),
      }),
    );

    setClientVaultStorage(null);
  });

  it("returns error when user is not signed in", async () => {
    const outputs: unknown[] = [];
    const handler = createClientVaultToolOnToolCall({
      userId: null,
      vaultCacheKey: "local:test",
      addToolOutput: (opts) => {
        outputs.push(opts);
      },
    });

    await handler({
      toolCall: {
        toolCallId: "call-2",
        toolName: "vault_write",
        input: { path: "x.md", content: "# x", reason: "t" },
      },
    } as Parameters<typeof handler>[0]);

    expect(outputs[0]).toEqual(
      expect.objectContaining({
        state: "output-error",
        errorText: expect.stringContaining("Sign in"),
      }),
    );
  });
});