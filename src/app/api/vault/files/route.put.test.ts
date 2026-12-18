import { beforeEach, describe, expect, mock, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";

const vault = new InMemoryVaultStorage();
const userId = "hosted-put-user";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => userId,
  requireHostedUserId: async () => userId,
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

  test("createOnly returns 409 NOTE_ALREADY_EXISTS and leaves existing note untouched", async () => {
    await vault.write(userId, "taken.md", "EXISTING_HOSTED_BODY");

    const response = await PUT(
      new Request("http://localhost/api/vault/files", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "taken.md",
          content: "SHOULD_NOT_LAND",
          createOnly: true,
        }),
      }),
    );
    expect(response.status).toBe(409);
    const payload = (await response.json()) as {
      code?: string;
      already_exists?: boolean;
      path?: string;
    };
    expect(payload.code).toBe("NOTE_ALREADY_EXISTS");
    expect(payload.already_exists).toBe(true);
    expect(payload.path).toBe("taken.md");
    expect(await vault.read(userId, "taken.md")).toBe("EXISTING_HOSTED_BODY");
  });

  test("createOnly creates when path is free", async () => {
    const response = await PUT(
      new Request("http://localhost/api/vault/files", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "new-note.md",
          content: "# hello",
          createOnly: true,
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await vault.read(userId, "new-note.md")).toBe("# hello");
  });
});