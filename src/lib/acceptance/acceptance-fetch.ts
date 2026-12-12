import { buildAcceptanceE2EHeaders } from "./client-headers";

/** fetch() that attaches acceptance E2E identity headers when enabled. */
export async function acceptanceFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  userId?: string | null,
): Promise<Response> {
  const acceptanceHeaders = buildAcceptanceE2EHeaders(userId);
  if (Object.keys(acceptanceHeaders).length === 0) {
    return fetch(input, init);
  }
  const headers = new Headers(init?.headers);
  for (const [key, value] of Object.entries(acceptanceHeaders)) {
    headers.set(key, value);
  }
  return fetch(input, { ...init, headers });
}
