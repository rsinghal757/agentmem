import {
  buildAcceptanceE2EHeaders,
  buildHostedStorageAuthHeaders,
} from "./client-headers";

function mergeFetchHeaders(
  init: RequestInit | undefined,
  extra: Record<string, string>,
): RequestInit {
  if (Object.keys(extra).length === 0) {
    return init ?? {};
  }
  const headers = new Headers(init?.headers);
  for (const [key, value] of Object.entries(extra)) {
    headers.set(key, value);
  }
  return { ...init, headers };
}

/** fetch() that attaches acceptance / accountless identity headers when enabled. */
export async function acceptanceFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  userId?: string | null,
): Promise<Response> {
  return fetch(input, mergeFetchHeaders(init, buildAcceptanceE2EHeaders(userId)));
}

/**
 * fetch() for hosted vault / storage APIs.
 * Never sends `x-agentmem-local-user-id`; only gated acceptance headers or Clerk cookies.
 */
export async function hostedStorageFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  userId?: string | null,
): Promise<Response> {
  return fetch(
    input,
    mergeFetchHeaders(init, buildHostedStorageAuthHeaders(userId)),
  );
}
