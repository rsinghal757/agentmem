import { afterEach, describe, expect, test } from "bun:test";
import {
  ACCEPTANCE_USER_ID_PREFIX,
  isAcceptanceE2EEnabled,
  isAcceptanceUserId,
} from "./acceptance-mode";
import { parseAcceptanceUserIdHeader } from "./acceptance-identity";

const ORIGINAL = {
  ACCEPTANCE_E2E: process.env.ACCEPTANCE_E2E,
  RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT,
  RAILWAY_ENVIRONMENT_NAME: process.env.RAILWAY_ENVIRONMENT_NAME,
  RAILWAY_ENVIRONMENT_ID: process.env.RAILWAY_ENVIRONMENT_ID,
  RAILWAY_PROJECT_ID: process.env.RAILWAY_PROJECT_ID,
  RAILWAY_DEPLOYMENT_ID: process.env.RAILWAY_DEPLOYMENT_ID,
  RAILWAY_PUBLIC_DOMAIN: process.env.RAILWAY_PUBLIC_DOMAIN,
  VERCEL_ENV: process.env.VERCEL_ENV,
  CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
  NODE_ENV: process.env.NODE_ENV,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("acceptance mode production guards", () => {
  function clearDeployMarkers() {
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.RAILWAY_ENVIRONMENT_ID;
    delete process.env.RAILWAY_PROJECT_ID;
    delete process.env.RAILWAY_DEPLOYMENT_ID;
    delete process.env.RAILWAY_PUBLIC_DOMAIN;
    delete process.env.VERCEL_ENV;
  }

  test("ACCEPTANCE_E2E alone enables local acceptance mode", () => {
    clearDeployMarkers();
    delete process.env.CLERK_SECRET_KEY;
    process.env.ACCEPTANCE_E2E = "1";
    // next start sets NODE_ENV=production; acceptance must still work locally.
    expect(isAcceptanceE2EEnabled()).toBe(true);
  });

  test("RAILWAY_ENVIRONMENT forces acceptance mode off even when ACCEPTANCE_E2E=1", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_ENVIRONMENT = "production";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("RAILWAY_ENVIRONMENT_NAME forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("RAILWAY_ENVIRONMENT_ID forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_ENVIRONMENT_ID = "env-abc";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("RAILWAY_PROJECT_ID forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_PROJECT_ID = "proj-abc";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("RAILWAY_DEPLOYMENT_ID forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_DEPLOYMENT_ID = "deploy-abc";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("VERCEL_ENV=production forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.VERCEL_ENV = "production";
    delete process.env.CLERK_SECRET_KEY;
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });

  test("CLERK_SECRET_KEY forces acceptance mode off", () => {
    clearDeployMarkers();
    process.env.ACCEPTANCE_E2E = "1";
    process.env.CLERK_SECRET_KEY = "sk_live_real_key_value";
    expect(isAcceptanceE2EEnabled()).toBe(false);
  });
});

describe("acceptance identity prefix", () => {
  test("isAcceptanceUserId only matches acceptance: prefix", () => {
    expect(isAcceptanceUserId(`${ACCEPTANCE_USER_ID_PREFIX}profile-a`)).toBe(true);
    expect(isAcceptanceUserId("user_123")).toBe(false);
    expect(isAcceptanceUserId("local-guest:abc")).toBe(false);
  });

  test("user_123 is rejected while acceptance:profile-a is accepted", () => {
    expect(parseAcceptanceUserIdHeader("user_123")).toBeNull();
    expect(parseAcceptanceUserIdHeader("local-guest:abc")).toBeNull();
    expect(parseAcceptanceUserIdHeader("e2e:profile")).toBeNull();
    expect(parseAcceptanceUserIdHeader(`${ACCEPTANCE_USER_ID_PREFIX}user_123`)).toBeNull();
    expect(parseAcceptanceUserIdHeader(`${ACCEPTANCE_USER_ID_PREFIX}profile-a`)).toBe(
      "acceptance:profile-a",
    );
  });
});
