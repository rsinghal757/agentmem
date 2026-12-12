import { beforeEach, describe, expect, mock, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";

const vault = new InMemoryVaultStorage();
const userId = "hosted-put-user";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => userId,
}));

mock.module("@/lib/vault/storage", () => ({
  getVaultStorage: () => vault,
  getPolicyVaultStorage: () => vault,
}));

const { PUT } = await import("./route");

describe("PUT /api/vault/files", () => {
  beforeEach(async () => {
    await vault.clear();
  });

  test("accepts empty string note content", async () => {
    const response = await PUT(
      new Request("http://localhost/api/vault/files", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "empty.md", content: "" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await vault.read(userId, "empty.md")).toBe("");
  });

  test("returns noteId and currentRevisionId for post-write v2 reseal", async () => {
    const response = await PUT(
      new Request("http://localhost/api/vault/files", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "sealed.md", content: "# body" }),
      }),
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success: boolean;
      path: string;
      noteId: string | null;
      currentRevisionId: string | null;
    };
    expect(payload.success).toBe(true);
    expect(payload.path).toBe("sealed.md");
    expect(typeof payload.noteId).toBe("string");
    expect(typeof payload.currentRevisionId).toBe("string");
  });
});