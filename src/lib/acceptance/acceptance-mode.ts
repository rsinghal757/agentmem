/**
 * Wave 3 acceptance E2E harness flags.
 *
 * When `ACCEPTANCE_E2E=1` (server) and optionally `NEXT_PUBLIC_ACCEPTANCE_E2E=true`
 * (client header injection), the app may:
 * - resolve identity from `x-acceptance-user-id` instead of Clerk
 * - expose the deterministic `acceptance` inference provider (stub LLM)
 *
 * Hard-disabled on Railway / Vercel production / when a real Clerk secret is set.
 * Local `bun run test:e2e:acceptance` uses `next start` (NODE_ENV=production) and
 * remains allowed when none of those deployment signals are present.
 */

import { hasRailwayDeployMarker } from "../host/railway-deploy-markers";

export const ACCEPTANCE_USER_HEADER = "x-acceptance-user-id";
export const ACCEPTANCE_USER_ID_PREFIX = "acceptance:";

function hasRealClerkSecretKey(): boolean {
  const key = process.env.CLERK_SECRET_KEY?.trim();
  if (!key) return false;
  // Placeholder / empty-looking values used in some local templates.
  if (key === "sk_test_placeholder" || key === "REPLACE_ME") return false;
  return key.length > 0;
}

function isDeployedProductionHost(): boolean {
  if (hasRailwayDeployMarker(process.env)) return true;
  if (process.env.VERCEL_ENV === "production") return true;
  return false;
}

/**
 * Server-side acceptance harness gate. Returns false when deployment / Clerk
 * signals indicate a real production (or Clerk-backed) host — even if
 * `ACCEPTANCE_E2E=1` is set.
 */
export function isAcceptanceE2EEnabled(): boolean {
  const flag = process.env.ACCEPTANCE_E2E?.trim().toLowerCase();
  if (!(flag === "1" || flag === "true" || flag === "yes")) {
    return false;
  }
  if (isDeployedProductionHost()) {
    return false;
  }
  if (hasRealClerkSecretKey()) {
    return false;
  }
  return true;
}

/** Client-side build flag so browsers inject the acceptance user header. */
export function isAcceptanceE2EClientEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ACCEPTANCE_E2E === "true";
}

export function isAcceptanceUserId(userId: string | null | undefined): boolean {
  return (
    typeof userId === "string" && userId.startsWith(ACCEPTANCE_USER_ID_PREFIX)
  );
}
