/**
 * Wave 3 acceptance E2E harness flags.
 *
 * When `ACCEPTANCE_E2E=1` (server) and optionally `NEXT_PUBLIC_ACCEPTANCE_E2E=true`
 * (client header injection), the app may:
 * - resolve identity from `x-acceptance-user-id` instead of Clerk
 * - expose the deterministic `acceptance` inference provider (stub LLM)
 *
 * Never enable in production deployments.
 */

export const ACCEPTANCE_USER_HEADER = "x-acceptance-user-id";

export function isAcceptanceE2EEnabled(): boolean {
  const flag = process.env.ACCEPTANCE_E2E?.trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

/** Client-side build flag so browsers inject the acceptance user header. */
export function isAcceptanceE2EClientEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ACCEPTANCE_E2E === "true";
}
