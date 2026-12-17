/**
 * Build-time guard: NEXT_PUBLIC_E2E_* hooks must never bake into real deployments.
 *
 * CI/test builds may opt in with AGENTMEM_ALLOW_E2E_HOOKS=1 outside deploy markers.
 * Opt-in never overrides a deployment context.
 */

import {
  hasRailwayDeployMarker,
  type EnvLike,
} from "../host/railway-deploy-markers";

export const NEXT_PUBLIC_E2E_PREFIX = "NEXT_PUBLIC_E2E_";
export const AGENTMEM_ALLOW_E2E_HOOKS = "AGENTMEM_ALLOW_E2E_HOOKS";

/** Non-empty NEXT_PUBLIC_E2E_* keys present in env (sorted). */
export function listSetNextPublicE2eEnvKeys(env: EnvLike = process.env): string[] {
  return Object.keys(env)
    .filter((key) => key.startsWith(NEXT_PUBLIC_E2E_PREFIX))
    .filter((key) => Boolean(env[key]?.trim()))
    .sort();
}

/**
 * True when the build is running in a real host deployment context.
 * Matches markers this repo already uses (Railway / Vercel), including preview.
 */
export function isDeploymentBuildContext(env: EnvLike = process.env): boolean {
  if (hasRailwayDeployMarker(env)) return true;
  const vercelEnv = env.VERCEL_ENV?.trim();
  if (vercelEnv === "production" || vercelEnv === "preview") return true;
  return false;
}

export function isE2eHooksOptIn(env: EnvLike = process.env): boolean {
  const flag = env[AGENTMEM_ALLOW_E2E_HOOKS]?.trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

/**
 * Refuse builds that would bake NEXT_PUBLIC_E2E_* into a client bundle unless
 * this is an explicit non-deploy CI/test bake with AGENTMEM_ALLOW_E2E_HOOKS=1.
 */
export function assertE2eHooksAllowedForBuild(env: EnvLike = process.env): void {
  const keys = listSetNextPublicE2eEnvKeys(env);
  if (keys.length === 0) {
    return;
  }

  const listed = keys.join(", ");

  if (isDeploymentBuildContext(env)) {
    throw new Error(
      `Refusing to build with ${listed} set in a deployment context ` +
        `(RAILWAY_ENVIRONMENT / RAILWAY_ENVIRONMENT_NAME / RAILWAY_ENVIRONMENT_ID / ` +
        `RAILWAY_PROJECT_ID / RAILWAY_DEPLOYMENT_ID / RAILWAY_PUBLIC_DOMAIN / ` +
        `VERCEL_ENV=production|preview). ` +
        `NEXT_PUBLIC_E2E_* hooks must never ship in deployed builds ` +
        `(AGENTMEM_ALLOW_E2E_HOOKS cannot override deploy).`,
    );
  }

  if (!isE2eHooksOptIn(env)) {
    throw new Error(
      `Refusing to build with ${listed} set. ` +
        `Set AGENTMEM_ALLOW_E2E_HOOKS=1 for CI/test-only builds outside deployments.`,
    );
  }
}
