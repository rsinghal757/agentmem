/**
 * Guest IDs must never drive hosted vault execution via /api/chat.
 * A client-claimed vaultMode:"hosted" with local-guest identity must 401/403
 * before any hosted vault / settings / inference storage access.
 *
 * These assertions must FAIL on ea943ca (and on fef1dec before this fix).
 *
 * Mocks are re-installed each test so suite-wide mock.module pollution cannot
 * weaken the gate or break the local-guest happy path.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { ACCOUNTLESS_USER_HEADER } from "@/lib/identity/accountless-shared";
import { resetAcceptanceE2EBootstrapForTests } from "@/lib/acceptance/bootstrap";
import { setIdentityProvider } from "@/lib/identity/identity";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";

const guestId = `${LOCAL_GUEST_USER_ID_PREFIX}chat-hosted-probe`;
let headerStore = new Headers();
const storageTouches: string[] = [];

async function resolveTestUserId(): Promise<string | null> {
  const { ensureAcceptanceE2EBootstrapped } = await import(
    "@/lib/acceptance/bootstrap"
  );
  const { getIdentityProvider } = await import("@/lib/identity/identity");
  ensureAcceptanceE2EBootstrapped();
  return getIdentityProvider().resolveUserId();
}

async function resolveHostedTestUserId(): Promise<string | null> {
  const userId = await resolveTestUserId();
  if (!userId) return null;
  if (userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)) return null;
  return userId;
}

function installChatTestMocks() {
  mock.module("next/headers", () => ({
    headers: async () => headerStore,
  }));
  mock.module("@/lib/auth", () => ({
    requireUserId: resolveTestUserId,
    requireHostedUserId: resolveHostedTestUserId,
  }));
  mock.module("@/lib/vault/storage", () => ({
    getVaultStorage: () => {
      storageTouches.push("getVaultStorage");
      throw new Error("hosted_vault_must_not_be_touched");
    },
    getPolicyVaultStorage: () => {
      storageTouches.push("getPolicyVaultStorage");
      throw new Error("hosted_vault_must_not_be_touched");
    },
  }));
  mock.module("@/lib/inference/resolve", () => ({
    InferenceResolveError: class InferenceResolveError extends Error {
      code = "UNAVAILABLE";
      providerId?: string;
      inferenceMode?: string;
    },
    resolveInferenceForUser: async () => {
      storageTouches.push("resolveInferenceForUser");
      return {
        providerId: "test",
        modelId: "test-model",
        inferenceMode: "hosted" as const,
      };
    },
  }));
  mock.module("@/lib/inference/registry", () => ({
    getInferenceRegistry: () => ({}),
  }));
  mock.module("@/lib/inference/preferences/storage", () => ({
    getInferencePreferencesStorage: () => {
      storageTouches.push("getInferencePreferencesStorage");
      return {};
    },
  }));
  mock.module("@/lib/agent/resolve-agent-settings", () => ({
    resolveAgentSettingsForChat: async () => {
      storageTouches.push("resolveAgentSettingsForChat");
      return { policy: {}, contextDisclosure: {} };
    },
  }));
  mock.module("@/lib/agent/permissions/database-storage", () => ({
    getAgentSettingsStorage: () => {
      storageTouches.push("getAgentSettingsStorage");
      return {};
    },
    getAuthoritativeAgentSettings: async () => {
      storageTouches.push("getAuthoritativeAgentSettings");
      return { policy: {}, contextDisclosure: {} };
    },
  }));
  mock.module("@/lib/agent/context-disclosure", () => ({
    resolveCoreContextForAgent: () => ({ text: "" }),
  }));
  mock.module("@/lib/agent/agent", () => ({
    createAgent: () => {
      storageTouches.push("createAgent");
      return {};
    },
  }));
  mock.module("ai", () => ({
    createAgentUIStreamResponse: async () => {
      storageTouches.push("createAgentUIStreamResponse");
      return new Response("ok", { status: 200 });
    },
  }));
}

installChatTestMocks();

const { POST } = await import("./route");

function guestHostedChatRequest(): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      vaultMode: "hosted",
      userId: guestId,
      vaultCacheKey: `hosted:${guestId}:lk0`,
      threadId: "thread-guest-hosted",
    }),
  });
}

function guestLocalChatRequest(): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-agentmem-inference-mode": "byok",
    },
    body: JSON.stringify({
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      vaultMode: "local",
      userId: guestId,
      vaultCacheKey: `local:${guestId}:lk0`,
      threadId: "thread-guest-local",
      localVaultContext: "# Core\nlocal only",
    }),
  });
}

describe("POST /api/chat: guest hosted vaultMode rejected", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const previousSecret = process.env.CLERK_SECRET_KEY;
  const previousAcceptance = process.env.ACCEPTANCE_E2E;

  beforeEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.ACCEPTANCE_E2E;
    headerStore = new Headers();
    headerStore.set(ACCOUNTLESS_USER_HEADER, guestId);
    storageTouches.length = 0;
    installChatTestMocks();
  });

  afterEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    if (previousPublishable === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
    }
    if (previousSecret === undefined) {
      delete process.env.CLERK_SECRET_KEY;
    } else {
      process.env.CLERK_SECRET_KEY = previousSecret;
    }
    if (previousAcceptance === undefined) {
      delete process.env.ACCEPTANCE_E2E;
    } else {
      process.env.ACCEPTANCE_E2E = previousAcceptance;
    }
  });

  test("guest-ID + vaultMode hosted is rejected before hosted vault storage access", async () => {
    const response = await POST(guestHostedChatRequest());
    expect([401, 403]).toContain(response.status);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBeTruthy();
    expect(storageTouches).toEqual([]);
  });

  test("guest-ID + vaultMode local still works (no hosted vault storage)", async () => {
    const response = await POST(guestLocalChatRequest());
    expect(response.status).toBe(200);
    expect(
      storageTouches.filter(
        (t) => t === "getVaultStorage" || t === "getPolicyVaultStorage",
      ),
    ).toEqual([]);
    expect(storageTouches).toContain("createAgent");
    expect(storageTouches).toContain("createAgentUIStreamResponse");
  });
});
