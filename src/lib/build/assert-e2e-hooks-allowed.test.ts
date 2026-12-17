import { describe, expect, test } from "bun:test";
import {
  AGENTMEM_ALLOW_E2E_HOOKS,
  assertE2eHooksAllowedForBuild,
  isDeploymentBuildContext,
  listSetNextPublicE2eEnvKeys,
} from "./assert-e2e-hooks-allowed";

function baseEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    RAILWAY_ENVIRONMENT: undefined,
    RAILWAY_ENVIRONMENT_NAME: undefined,
    RAILWAY_ENVIRONMENT_ID: undefined,
    RAILWAY_PROJECT_ID: undefined,
    RAILWAY_DEPLOYMENT_ID: undefined,
    RAILWAY_PUBLIC_DOMAIN: undefined,
    VERCEL_ENV: undefined,
    [AGENTMEM_ALLOW_E2E_HOOKS]: undefined,
    NEXT_PUBLIC_E2E_HARDENING_V1V2: undefined,
    NEXT_PUBLIC_E2E_UNDO_DELAY_MS: undefined,
    NEXT_PUBLIC_ACCEPTANCE_E2E: undefined,
    ...overrides,
  };
}

describe("assertE2eHooksAllowedForBuild", () => {
  test("flag set + deploy env -> throws", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
      VERCEL_ENV: "production",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).toThrow(/NEXT_PUBLIC_E2E_/);
  });

  test("flag set + no opt-in -> throws", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).toThrow(
      /AGENTMEM_ALLOW_E2E_HOOKS/,
    );
  });

  test("flag set + opt-in in non-deploy -> ok", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
      [AGENTMEM_ALLOW_E2E_HOOKS]: "1",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).not.toThrow();
  });

  test("flag set + opt-in + deploy env -> still throws", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_UNDO_DELAY_MS: "50",
      [AGENTMEM_ALLOW_E2E_HOOKS]: "1",
      RAILWAY_ENVIRONMENT: "production",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).toThrow(/deploy/i);
  });

  test("no flags -> ok", () => {
    const env = baseEnv({
      VERCEL_ENV: "production",
      [AGENTMEM_ALLOW_E2E_HOOKS]: "1",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).not.toThrow();
  });

  test("empty NEXT_PUBLIC_E2E_* values are treated as unset", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_HARDENING_V1V2: "",
      NEXT_PUBLIC_E2E_UNDO_DELAY_MS: "   ",
      VERCEL_ENV: "preview",
    });
    expect(listSetNextPublicE2eEnvKeys(env)).toEqual([]);
    expect(() => assertE2eHooksAllowedForBuild(env)).not.toThrow();
  });

  test("VERCEL_ENV=preview is a deployment context", () => {
    expect(
      isDeploymentBuildContext(baseEnv({ VERCEL_ENV: "preview" })),
    ).toBe(true);
  });

  test("RAILWAY_ENVIRONMENT_NAME alone is a deployment context", () => {
    expect(
      isDeploymentBuildContext(
        baseEnv({ RAILWAY_ENVIRONMENT_NAME: "production" }),
      ),
    ).toBe(true);
  });

  test("RAILWAY_ENVIRONMENT_ID alone is a deployment context", () => {
    expect(
      isDeploymentBuildContext(baseEnv({ RAILWAY_ENVIRONMENT_ID: "env-abc" })),
    ).toBe(true);
  });

  test("RAILWAY_PROJECT_ID alone is a deployment context", () => {
    expect(
      isDeploymentBuildContext(baseEnv({ RAILWAY_PROJECT_ID: "proj-abc" })),
    ).toBe(true);
  });

  test("RAILWAY_DEPLOYMENT_ID alone is a deployment context", () => {
    expect(
      isDeploymentBuildContext(
        baseEnv({ RAILWAY_DEPLOYMENT_ID: "deploy-abc" }),
      ),
    ).toBe(true);
  });

  test("flag set + opt-in + RAILWAY_ENVIRONMENT_NAME still throws", () => {
    const env = baseEnv({
      NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
      [AGENTMEM_ALLOW_E2E_HOOKS]: "1",
      RAILWAY_ENVIRONMENT_NAME: "production",
    });
    expect(() => assertE2eHooksAllowedForBuild(env)).toThrow(/deploy/i);
  });

  test("NEXT_PUBLIC_ACCEPTANCE_E2E is outside the E2E_ prefix", () => {
    const env = baseEnv({
      NEXT_PUBLIC_ACCEPTANCE_E2E: "true",
      VERCEL_ENV: "production",
    });
    expect(listSetNextPublicE2eEnvKeys(env)).toEqual([]);
    expect(() => assertE2eHooksAllowedForBuild(env)).not.toThrow();
  });
});
