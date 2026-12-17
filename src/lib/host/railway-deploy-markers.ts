/**
 * Shared Railway deployment env markers used by build guards and acceptance mode.
 * Any non-empty value means we are in a real Railway deploy context.
 */

export const RAILWAY_DEPLOY_MARKER_ENV_KEYS = [
  "RAILWAY_ENVIRONMENT",
  "RAILWAY_ENVIRONMENT_NAME",
  "RAILWAY_ENVIRONMENT_ID",
  "RAILWAY_PROJECT_ID",
  "RAILWAY_DEPLOYMENT_ID",
  "RAILWAY_PUBLIC_DOMAIN",
] as const;

export type EnvLike = Record<string, string | undefined>;

/** True when any Railway deploy marker is non-empty after trim. */
export function hasRailwayDeployMarker(env: EnvLike = process.env): boolean {
  for (const key of RAILWAY_DEPLOY_MARKER_ENV_KEYS) {
    if (env[key]?.trim()) return true;
  }
  return false;
}
