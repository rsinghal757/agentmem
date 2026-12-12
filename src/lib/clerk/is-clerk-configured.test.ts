import { describe, expect, test } from "bun:test";
import {
  isClerkConfigured,
  isClerkPublishableKeyConfigured,
  isClerkSecretKeyConfigured,
} from "./is-clerk-configured";

describe("is-clerk-configured", () => {
  test("detects missing keys as unconfigured", () => {
    const prevPub = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    const prevSecret = process.env.CLERK_SECRET_KEY;
    try {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      delete process.env.CLERK_SECRET_KEY;
      expect(isClerkPublishableKeyConfigured()).toBe(false);
      expect(isClerkSecretKeyConfigured()).toBe(false);
      expect(isClerkConfigured()).toBe(false);
    } finally {
      if (prevPub !== undefined) process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = prevPub;
      else delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      if (prevSecret !== undefined) process.env.CLERK_SECRET_KEY = prevSecret;
      else delete process.env.CLERK_SECRET_KEY;
    }
  });

  test("requires both keys for isClerkConfigured", () => {
    const prevPub = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    const prevSecret = process.env.CLERK_SECRET_KEY;
    try {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_x";
      delete process.env.CLERK_SECRET_KEY;
      expect(isClerkPublishableKeyConfigured()).toBe(true);
      expect(isClerkConfigured()).toBe(false);
      process.env.CLERK_SECRET_KEY = "sk_test_x";
      expect(isClerkConfigured()).toBe(true);
    } finally {
      if (prevPub !== undefined) process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = prevPub;
      else delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      if (prevSecret !== undefined) process.env.CLERK_SECRET_KEY = prevSecret;
      else delete process.env.CLERK_SECRET_KEY;
    }
  });
});
