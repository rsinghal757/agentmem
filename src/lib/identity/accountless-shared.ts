import {
  LOCAL_GUEST_USER_ID_PREFIX,
  isLocalGuestUserId,
} from "@/lib/account/local-guest-identity";

/** Header clients send in accountless production (no Clerk keys) for guest identity. */
export const ACCOUNTLESS_USER_HEADER = "x-agentmem-local-user-id";

/**
 * Parse and validate a local-guest user id from a header value.
 * Only `local-guest:…` ids are accepted — never Clerk `user_*`.
 */
export function parseAccountlessUserIdHeader(
  raw: string | null | undefined,
): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 200) {
    return null;
  }
  if (!trimmed.startsWith(LOCAL_GUEST_USER_ID_PREFIX)) {
    return null;
  }
  if (!isLocalGuestUserId(trimmed)) {
    return null;
  }
  const rest = trimmed.slice(LOCAL_GUEST_USER_ID_PREFIX.length);
  if (!rest) return null;
  // Reject nested Clerk-looking suffixes disguised under the prefix.
  if (/^user_[A-Za-z0-9_-]+$/.test(rest)) {
    return null;
  }
  return trimmed;
}
