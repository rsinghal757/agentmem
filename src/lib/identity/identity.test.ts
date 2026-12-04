import { describe, expect, test, afterEach } from "bun:test";
import type { IdentityProvider } from "@/types/identity";
import { ClerkIdentityProvider } from "./clerk-provider";
import { getIdentityProvider, setIdentityProvider } from "./identity";
import { resetLegacyUserMigrationCache } from "./legacy-user-migration";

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
  afterEach(() => {
    resetLegacyUserMigrationCache();
  });

  test("returns null without session", async () => {
    const provider = new ClerkIdentityProvider(
      async () => ({ userId: null }) as Awaited<ReturnType<typeof import("@clerk/nextjs/server").auth>>,
    );
    expect(await provider.resolveUserId()).toBeNull();
  });

  test("returns user id when session present", async () => {
    const provider = new ClerkIdentityProvider(
      async () => ({ userId: "user_abc" }) as Awaited<ReturnType<typeof import("@clerk/nextjs/server").auth>>,
    );
    expect(await provider.resolveUserId()).toBe("user_abc");
  });
});