import { describe, expect, test, afterEach, beforeEach } from "bun:test";
import type { IdentityProvider } from "@/types/identity";
import { ClerkIdentityProvider } from "./clerk-provider";
import { getIdentityProvider, setIdentityProvider } from "./identity";

type AuthSession = Awaited<ReturnType<typeof import("@clerk/nextjs/server").auth>>;

describe("identity provider DI", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const previousSecret = process.env.CLERK_SECRET_KEY;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test";
    process.env.CLERK_SECRET_KEY = "sk_test";
    setIdentityProvider(null);
  });

  afterEach(() => {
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
  });

  test("getIdentityProvider returns Clerk provider when keys are configured", () => {
    expect(getIdentityProvider().id).toBe("clerk");
  });

  test("setIdentityProvider swaps implementation", async () => {
    const stub: IdentityProvider = {
      id: "test",
      resolveUserId: async () => "user-test-123",
    };
    setIdentityProvider(stub);
    expect(await getIdentityProvider().resolveUserId()).toBe("user-test-123");
  });
});

describe("ClerkIdentityProvider", () => {
  test("returns null without session and does not run legacy migration", async () => {
    let migrationCalled = false;
    const provider = new ClerkIdentityProvider({
      isSecretConfigured: () => true,
      resolveAuth: async () => ({ userId: null }) as AuthSession,
      migrateLegacyUserData: async () => {
        migrationCalled = true;
      },
    });
    expect(await provider.resolveUserId()).toBeNull();
    expect(migrationCalled).toBe(false);
  });

  test("returns user id and invokes legacy migration hook with session id", async () => {
    let migratedUserId: string | undefined;
    const provider = new ClerkIdentityProvider({
      isSecretConfigured: () => true,
      resolveAuth: async () => ({ userId: "user_abc" }) as AuthSession,
      migrateLegacyUserData: async (userId) => {
        migratedUserId = userId;
      },
    });
    expect(await provider.resolveUserId()).toBe("user_abc");
    expect(migratedUserId).toBe("user_abc");
  });
});