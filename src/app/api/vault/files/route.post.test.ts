import { beforeEach, describe, expect, mock, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";

const vault = new InMemoryVaultStorage();
const userId = "hosted-post-user";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => userId,
  requireHostedUserId: async () => userId,
}));

mock.module("@/lib/vault/storage", () => ({
  getVaultStorage: () => vault,
  getPolicyVaultStorage: () => vault,
}));

const { POST } = await import("./route");

describe("POST /api/vault/files", () => {
  beforeEach(async () => {
    await vault.clear();
  });

  test("returns empty string content for an existing empty note (not 404)", async () => {
    await vault.write(userId, "empty.md", "");
    const response = await POST(
      new Request("http://localhost/api/vault/files", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "empty.md" }),
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string; path: string };
    expect(body.path).toBe("empty.md");
    expect(body.content).toBe("");
  });

  test("returns 404 only when the note is missing", async () => {
    const response = await POST(
      new Request("http://localhost/api/vault/files", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "missing.md" }),
      }),
    );
    expect(response.status).toBe(404);
  });
});
