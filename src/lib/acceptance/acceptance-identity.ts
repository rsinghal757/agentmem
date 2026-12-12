import { headers } from "next/headers";
import type { IdentityProvider } from "@/types/identity";
import {
  ACCEPTANCE_USER_HEADER,
  ACCEPTANCE_USER_ID_PREFIX,
  isAcceptanceE2EEnabled,
} from "./acceptance-mode";

/**
 * Parse and validate a synthetic acceptance user id from a header value.
 * Only `acceptance:…` ids are accepted — never Clerk `user_*`.
 */
export function parseAcceptanceUserIdHeader(
  raw: string | null | undefined,
): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 200) {
    return null;
  }
  if (!trimmed.startsWith(ACCEPTANCE_USER_ID_PREFIX)) {
    return null;
  }
  const rest = trimmed.slice(ACCEPTANCE_USER_ID_PREFIX.length);
  if (!rest || rest.length < 1) {
    return null;
  }
  // Reject nested Clerk-looking suffixes disguised under the prefix.
  if (/^user_[A-Za-z0-9_-]+$/.test(rest)) {
    return null;
  }
  return trimmed;
}

/**
 * Acceptance-only identity: trusts `x-acceptance-user-id` when ACCEPTANCE_E2E is on.
 * Synthetic ids must use the dedicated `acceptance:` prefix — never Clerk `user_*`.
 */
export class AcceptanceIdentityProvider implements IdentityProvider {
  readonly id = "acceptance-e2e";

  async resolveUserId(): Promise<string | null> {
    if (!isAcceptanceE2EEnabled()) {
      return null;
    }
    const headerStore = await headers();
    const raw = headerStore.get(ACCEPTANCE_USER_HEADER);
    return parseAcceptanceUserIdHeader(raw);
  }
}
