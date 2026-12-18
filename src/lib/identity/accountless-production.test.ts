/**
 * Wave 3 hardening Item 5: accountless production mode (no Clerk keys,
 * no ACCEPTANCE_E2E) must never 500 on Clerk auth(), and guest settings / BYOK
 * must work end-to-end.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { requireUserId, requireHostedUserId } from "@/lib/auth";
import {
  getIdentityProvider,
  setIdentityProvider,
} from "@/lib/identity/identity";
import { ClerkIdentityProvider } from "@/lib/identity/clerk-provider";
import {
  ACCOUNTLESS_USER_HEADER,
  AccountlessIdentityProvider,
  parseAccountlessUserIdHeader,
} from "@/lib/identity/accountless-provider";
import { resetAcceptanceE2EBootstrapForTests } from "@/lib/acceptance/bootstrap";
import {
  buildAcceptanceE2EHeaders,
  buildHostedStorageAuthHeaders,
  canAttemptHostedStorageAuth,
} from "@/lib/acceptance/client-headers";
import {
  resolveInferenceForUser,
  InferenceResolveError,
} from "@/lib/inference/resolve";
import { InMemoryInferencePreferencesStorage } from "@/lib/inference/preferences/memory-storage";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";

function stubRegistry(): InferenceProviderRegistry {
  const openrouter: InferenceProvider = {
    id: "openrouter",
    displayName: "OpenRouter",
    privacyClass: "remote-standard",
    capabilities: { tools: true, streaming: true },
    isAvailable: () => true,
    getProviderPrivacy: () => ({
      noteContentLeavesDevice: true,
      retention: "unknown",
      transportSummary: "test",
    }),
    getDefaultModelId: () => "model-a",
    listModels: async () => [],
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
  return {
    getDefaultProviderId: () => "openrouter",
    listProviders: () => [openrouter],
    listAvailableProviders: () => [openrouter],
    getProvider: (id?: string) => {
      if (!id || id === "openrouter") return openrouter;
      throw new Error(`unknown ${id}`);
    },
  };
}

describe("accountless production mode (Item 5)", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const previousSecret = process.env.CLERK_SECRET_KEY;
  const previousAcceptance = process.env.ACCEPTANCE_E2E;

  beforeEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.ACCEPTANCE_E2E;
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

  test("REPRO: ClerkIdentityProvider does not throw when secret key is absent", async () => {
    let authCalled = false;
    const provider = new ClerkIdentityProvider({
      isSecretConfigured: () => false,
      resolveAuth: async () => {
        authCalled = true;
        throw new Error("clerk_middleware_missing");
      },
    });
    expect(await provider.resolveUserId()).toBeNull();
    expect(authCalled).toBe(false);
  });

  test("REPRO: ClerkIdentityProvider swallows auth() crashes when secret present but broken", async () => {
    const provider = new ClerkIdentityProvider({
      isSecretConfigured: () => true,
      resolveAuth: async () => {
        throw new Error("clerk_secret_invalid");
      },
    });
    expect(await provider.resolveUserId()).toBeNull();
  });

  test("getIdentityProvider uses accountless provider when Clerk keys absent", () => {
    expect(getIdentityProvider().id).toBe("accountless-local");
  });

  test("parseAccountlessUserIdHeader accepts only local-guest ids", () => {
    expect(parseAccountlessUserIdHeader("local-guest:abc")).toBe("local-guest:abc");
    expect(parseAccountlessUserIdHeader("user_clerk")).toBeNull();
    expect(parseAccountlessUserIdHeader("acceptance:abc")).toBeNull();
    expect(parseAccountlessUserIdHeader("local-guest:user_abc")).toBeNull();
  });

  test("client headers send accountless guest id when Clerk publishable key absent", () => {
    const headers = buildAcceptanceE2EHeaders("local-guest:test-1");
    expect(headers[ACCOUNTLESS_USER_HEADER]).toBe("local-guest:test-1");
    expect(headers["x-acceptance-user-id"]).toBeUndefined();
  });

  test("hosted storage headers never attach local-guest id", () => {
    expect(buildHostedStorageAuthHeaders("local-guest:test-1")).toEqual({});
    expect(canAttemptHostedStorageAuth()).toBe(false);
  });

  test("requireUserId returns null (no 500) without Clerk and without guest header", async () => {
    mock.module("next/headers", () => ({
      headers: async () => new Headers(),
    }));
    setIdentityProvider(new AccountlessIdentityProvider());
    expect(await requireUserId()).toBeNull();
  });

  test("requireHostedUserId rejects local-guest ids even when accountless provider resolves them", async () => {
    mock.module("next/headers", () => ({
      headers: async () => {
        const h = new Headers();
        h.set(ACCOUNTLESS_USER_HEADER, "local-guest:hosted-must-reject");
        return h;
      },
    }));
    setIdentityProvider(new AccountlessIdentityProvider());
    expect(await requireUserId()).toBe("local-guest:hosted-must-reject");
    expect(await requireHostedUserId()).toBeNull();
  });

  test("guest BYOK in accountless local mode requires explicit client consent", async () => {
    const prefs = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser(
        "local-guest:byok-user",
        stubRegistry(),
        prefs,
        {
          localVaultMode: true,
          inferenceMode: "byok",
          byokConfigured: true,
          byokCredentials: {
            apiKey: "sk-test",
            providerKind: "openai",
            providerId: "openai",
            modelId: "gpt-4o-mini",
          },
        },
      ),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });

    const resolved = await resolveInferenceForUser(
      "local-guest:byok-user",
      stubRegistry(),
      prefs,
      {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: {
          apiKey: "sk-test",
          providerKind: "openai",
          providerId: "openai",
          modelId: "gpt-4o-mini",
        },
        explicitProviderConsents: {
          openai: new Date().toISOString(),
        },
      },
    );
    expect(resolved.inferenceMode).toBe("byok");
    expect(resolved.providerId).toBe("openai");
    expect(resolved.modelId).toBe("gpt-4o-mini");
  });

  test("hosted BYOK still requires consent when Clerk is configured", async () => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test";
    process.env.CLERK_SECRET_KEY = "sk_test";
    const prefs = new InMemoryInferencePreferencesStorage();
    await expect(
      resolveInferenceForUser("user_abc", stubRegistry(), prefs, {
        localVaultMode: true,
        inferenceMode: "byok",
        byokConfigured: true,
        byokCredentials: {
          apiKey: "sk-test",
          providerKind: "openai",
          providerId: "openai",
          modelId: "gpt-4o-mini",
        },
      }),
    ).rejects.toBeInstanceOf(InferenceResolveError);
  });
});
