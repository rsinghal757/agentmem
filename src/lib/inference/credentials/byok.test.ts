/**
 * Wave 3 / P2-3: User-provided inference credentials (BYOK).
 *
 * REPRO: before BYOK, users cannot configure/scoped/use their own keys,
 * consent/status cannot distinguish BYOK from hosted mode, and there is no
 * account-scoped encrypted credential store with teardown isolation.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  bindAccountScope,
  clearAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import { scopedStorageKey } from "@/lib/account/user-scoped-storage";
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
  clearByokCredentials,
  getByokCredentialStatus,
  hasByokCredentialsConfigured,
  readByokApiKey,
  readByokCredentialRecord,
  saveByokCredentials,
  validateByokApiKeyFormat,
} from "./storage";
import {
  buildByokPassThroughHeaders,
  parseByokPassThroughHeaders,
  redactByokSecretsFromValue,
} from "./headers";
import {
  createLanguageModelFromByok,
  probeByokCredentials,
  resolveByokProviderId,
} from "./create-model";
import {
  clearByokCredentialSession,
  peekByokCredentialSession,
  primeByokCredentialSession,
} from "./session";
import {
  fetchInferenceConsentState,
  isInferenceConsentAllowed,
} from "../inference-consent-state";
import { ACCOUNT_ISOLATED_STORAGE_KEYS } from "@/lib/account/user-scoped-storage";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("P2-3 BYOK inference credentials", () => {
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    ensureAccountRuntimeTeardownRegistered();
    await resetAccountScopeForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    clearByokCredentialSession();
  });

  afterEach(async () => {
    clearByokCredentialSession();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO: BYOK storage key is account-isolated", () => {
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(BYOK_CREDENTIALS_STORAGE_KEY);
  });

  test("save/read/clear BYOK credentials are account-scoped and never plaintext", async () => {
    await bindAccountScope({ userId: "user_A" });
    const driverA = getAccountScopedStorageDriver("user_A")!;

    await saveByokCredentials(
      driverA,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: "sk-test-secret-aaaa",
      },
      { userId: "user_A" },
    );

    expect(ls.getItem(BYOK_CREDENTIALS_STORAGE_KEY)).toBeNull();
    const raw = ls.getItem(scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, "user_A"));
    expect(raw).toBeTruthy();
    expect(raw).not.toContain("sk-test-secret-aaaa");
    expect(hasByokCredentialsConfigured(driverA)).toBe(true);

    const status = getByokCredentialStatus(driverA);
    expect(status?.configured).toBe(true);
    expect(status?.providerKind).toBe("openai");
    expect(status?.keyHint).toBe("aaaa");
    expect(JSON.stringify(status)).not.toContain("sk-test-secret-aaaa");

    const key = await readByokApiKey(driverA, { userId: "user_A" });
    expect(key).toBe("sk-test-secret-aaaa");

    clearByokCredentials(driverA);
    expect(hasByokCredentialsConfigured(driverA)).toBe(false);
    expect(await readByokApiKey(driverA, { userId: "user_A" })).toBeNull();
  });

  test("Account B never inherits Account A's BYOK credentials after switch/sign-out", async () => {
    await bindAccountScope({ userId: "user_A" });
    const driverA = getAccountScopedStorageDriver("user_A")!;
    await saveByokCredentials(
      driverA,
      {
        providerKind: "openai-compatible",
        providerId: "openai-compatible",
        modelId: "local-model",
        baseUrl: "https://llm.example.com/v1",
        apiKey: "user-a-key-zzzz",
      },
      { userId: "user_A" },
    );
    primeByokCredentialSession({
      userId: "user_A",
      apiKey: "user-a-key-zzzz",
      providerKind: "openai-compatible",
      providerId: "openai-compatible",
      modelId: "local-model",
      baseUrl: "https://llm.example.com/v1",
    });

    await clearAccountScope({ reason: "sign_out" });
    expect(peekByokCredentialSession()).toBeNull();

    await bindAccountScope({ userId: "user_B" });
    const driverB = getAccountScopedStorageDriver("user_B")!;
    expect(hasByokCredentialsConfigured(driverB)).toBe(false);
    expect(await readByokApiKey(driverB, { userId: "user_B" })).toBeNull();
    expect(peekByokCredentialSession()).toBeNull();

    // A's encrypted record remains under A's namespace only.
    expect(
      ls.getItem(scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, "user_A")),
    ).toBeTruthy();
  });

  test("BYOK pass-through headers never leak into redacted logs/responses", () => {
    const headers = buildByokPassThroughHeaders({
      apiKey: "sk-live-secret",
      providerKind: "openrouter",
      providerId: "openrouter",
      modelId: "minimax/minimax-m2.5",
    });
    expect(headers["x-agentmem-byok-api-key"]).toBe("sk-live-secret");

    const parsed = parseByokPassThroughHeaders(headers);
    expect(parsed?.apiKey).toBe("sk-live-secret");
    expect(parsed?.providerKind).toBe("openrouter");

    const redacted = redactByokSecretsFromValue({
      headers,
      message: "using sk-live-secret",
      nested: { key: "sk-live-secret" },
    });
    expect(JSON.stringify(redacted)).not.toContain("sk-live-secret");
  });

  test("fetchInferenceConsentState surfaces BYOK vs hosted mode", async () => {
    const byokState = await fetchInferenceConsentState("hosted", async () =>
      new Response(
        JSON.stringify({
          allowed: true,
          inferenceMode: "byok",
          byokConfigured: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    expect(isInferenceConsentAllowed(byokState)).toBe(true);
    expect(byokState.status).toBe("allowed");
    if (byokState.status === "allowed") {
      expect(byokState.inferenceMode).toBe("byok");
    }

    const missing = await fetchInferenceConsentState(
      "hosted",
      async () =>
        new Response(
          JSON.stringify({
            allowed: false,
            error: "BYOK_CREDENTIALS_REQUIRED",
            message: "Add your own API key in inference settings.",
            inferenceMode: "byok",
            settingsUrl: "/settings/inference",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      { inferenceMode: "byok", byokConfigured: false },
    );
    expect(missing.status).toBe("blocked");
    if (missing.status === "blocked") {
      expect(missing.inferenceMode).toBe("byok");
      expect(missing.gate.message).toContain("API key");
    }
  });

  test("createLanguageModelFromByok builds models for supported provider kinds", () => {
    expect(resolveByokProviderId({ providerKind: "openai", providerId: "openai" })).toBe(
      "openai",
    );
    const openai = createLanguageModelFromByok({
      providerKind: "openai",
      providerId: "openai",
      modelId: "gpt-4o-mini",
      apiKey: "sk-test",
    });
    expect(openai).toBeDefined();

    const compatible = createLanguageModelFromByok({
      providerKind: "openai-compatible",
      providerId: "openai-compatible",
      modelId: "llama3",
      baseUrl: "https://llm.chutes.ai/v1",
      apiKey: "ollama",
    });
    expect(compatible).toBeDefined();

    expect(() =>
      createLanguageModelFromByok({
        providerKind: "openai-compatible",
        providerId: "openai-compatible",
        modelId: "llama3",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "ollama",
      }),
    ).toThrow(/https/i);

    const anthropic = createLanguageModelFromByok({
      providerKind: "anthropic",
      providerId: "anthropic",
      modelId: "claude-3-5-haiku-latest",
      apiKey: "sk-ant-test",
    });
    expect(anthropic).toBeDefined();
  });

  test("validateByokApiKeyFormat rejects empty / whitespace keys", () => {
    expect(validateByokApiKeyFormat("")).toEqual({ ok: false, error: "empty" });
    expect(validateByokApiKeyFormat("   ")).toEqual({ ok: false, error: "empty" });
    expect(validateByokApiKeyFormat("sk-ok")).toEqual({ ok: true });
  });

  test("probeByokCredentials surfaces Chutes 401 and fetch aborts (no hang)", async () => {
    const rejected = await probeByokCredentials(
      {
        providerKind: "chutes",
        providerId: "chutes",
        modelId: "probe",
        apiKey: "sk-fake",
      },
      (async () =>
        new Response("unauthorized", { status: 401 })) as unknown as typeof fetch,
    );
    expect(rejected).toEqual({
      ok: false,
      error: "Chutes rejected this API key.",
    });

    const aborted = await probeByokCredentials(
      {
        providerKind: "chutes",
        providerId: "chutes",
        modelId: "probe",
        apiKey: "sk-fake",
      },
      (async () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        throw err;
      }) as unknown as typeof fetch,
    );
    expect(aborted).toEqual({
      ok: false,
      error: "Could not reach the provider to validate this key.",
    });
  });

  test("encrypted record prefers vault wrap mode when vault key provided", async () => {
    await bindAccountScope({ userId: "user_A" });
    const driverA = getAccountScopedStorageDriver("user_A")!;
    const vaultKey = new Uint8Array(32);
    crypto.getRandomValues(vaultKey);

    await saveByokCredentials(
      driverA,
      {
        providerKind: "openrouter",
        providerId: "openrouter",
        modelId: "minimax/minimax-m2.5",
        apiKey: "or-user-key",
      },
      { vaultKey, userId: "user_A" },
    );

    const record = readByokCredentialRecord(driverA);
    expect(record?.wrapMode).toBe("vault");
    expect(await readByokApiKey(driverA, { vaultKey, userId: "user_A" })).toBe(
      "or-user-key",
    );
  });

  test("wrapped BYOK key cannot be unwrapped under a different userId AAD", async () => {
    await bindAccountScope({ userId: "user_A" });
    const driverA = getAccountScopedStorageDriver("user_A")!;
    await saveByokCredentials(
      driverA,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: "sk-bound-to-a",
      },
      { userId: "user_A" },
    );
    expect(await readByokApiKey(driverA, { userId: "user_A" })).toBe("sk-bound-to-a");
    expect(await readByokApiKey(driverA, { userId: "user_B" })).toBeNull();
  });
});
