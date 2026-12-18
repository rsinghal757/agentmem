import { beforeEach, describe, expect, it, mock } from "bun:test";

let mockUserId: string | null = "user-a";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => mockUserId,
  requireHostedUserId: async () =>
    mockUserId?.startsWith("local-guest:") ? null : mockUserId,
}));

mock.module("@/lib/inference/resolve", () => ({
  InferenceResolveError: class InferenceResolveError extends Error {
    code = "UNAVAILABLE";
    providerId?: string;
  },
  resolveInferenceForUser: async () => ({
    providerId: "test",
    modelId: "test-model",
    inferenceMode: "hosted" as const,
  }),
}));

mock.module("@/lib/inference/registry", () => ({
  getInferenceRegistry: () => ({}),
}));

mock.module("@/lib/inference/preferences/storage", () => ({
  getInferencePreferencesStorage: () => ({}),
}));

mock.module("@/lib/agent/resolve-agent-settings", () => ({
  resolveAgentSettingsForChat: async () => ({
    policy: {},
    contextDisclosure: {},
  }),
}));

mock.module("@/lib/agent/permissions/database-storage", () => ({
  getAgentSettingsStorage: () => ({}),
}));

mock.module("@/lib/agent/context-disclosure", () => ({
  resolveCoreContextForAgent: () => ({ text: "" }),
}));

mock.module("@/lib/agent/agent", () => ({
  createAgent: () => ({}),
}));

mock.module("ai", () => ({
  createAgentUIStreamResponse: async () =>
    new Response("ok", { status: 200 }),
}));

describe("POST /api/chat routing validation", () => {
  beforeEach(() => {
    mockUserId = "user-a";
  });

  it("rejects requests that claim a different userId than the session", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [],
          vaultMode: "local",
          userId: "user-other",
          vaultCacheKey: "local:user-a:lk0",
          threadId: "thread-1",
        }),
      }),
    );
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error?: string };
    expect(json.error).toBe("USER_MISMATCH");
  });

  it("rejects requests whose vaultCacheKey belongs to another vault/user", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [],
          vaultMode: "local",
          userId: "user-a",
          vaultCacheKey: "local:user-other:lk0",
          threadId: "thread-1",
        }),
      }),
    );
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error?: string };
    expect(json.error).toBe("VAULT_MISMATCH");
  });

  it("rejects requests missing active thread/vault routing fields", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [],
          vaultMode: "hosted",
        }),
      }),
    );
    expect(response.status).toBe(400);
  });

  it("accepts a request that matches the authenticated active vault/user/thread", async () => {
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [],
          vaultMode: "hosted",
          userId: "user-a",
          vaultCacheKey: "hosted:user-a:lk0",
          threadId: "thread-1",
          priorAgentSteps: 0,
        }),
      }),
    );
    expect(response.status).toBe(200);
  });
});
