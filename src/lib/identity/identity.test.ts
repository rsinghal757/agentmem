import { describe, expect, test, afterEach } from "bun:test";
import type { IdentityProvider } from "@/types/identity";
import { ClerkIdentityProvider } from "./clerk-provider";
import { getIdentityProvider, setIdentityProvider } from "./identity";

type AuthSession = Awaited<ReturnType<typeof import("@clerk/nextjs/server").auth>>;

describe("identity provider DI", () => {
  afterEach(() => {
    setIdentityProvider(null);
  });

  test("getIdentityProvider returns Clerk provider by default", () => {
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
      resolveAuth: async () => ({ userId: "user_abc" }) as AuthSession,
      migrateLegacyUserData: async (userId) => {
        migratedUserId = userId;
      },
    });
    expect(await provider.resolveUserId()).toBe("user_abc");
    expect(migratedUserId).toBe("user_abc");
  });
});