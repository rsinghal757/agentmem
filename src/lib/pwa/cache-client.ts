import { AGENTMEM_CACHE_PREFIX, SW_MESSAGE_CLEAR_CACHES } from "./cache-policy";

export function shouldClearSwCacheOnUserChange(
  previousUserId: string | null,
  nextUserId: string | null,
  hasRecordedSession: boolean,
): boolean {
  if (!hasRecordedSession) {
    return false;
  }
  return previousUserId !== nextUserId;
}

/** Remove all AgentMem service worker caches from the page context. */
export async function clearAgentmemServiceWorkerCaches(): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }

  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(AGENTMEM_CACHE_PREFIX))
        .map((key) => caches.delete(key)),
    );
  }

  if (!("serviceWorker" in navigator)) {
    return;
  }

  const message = { type: SW_MESSAGE_CLEAR_CACHES };
  navigator.serviceWorker.controller?.postMessage(message);

  const registration = await navigator.serviceWorker.getRegistration("/");
  registration?.active?.postMessage(message);
}

export function shouldRegisterServiceWorker(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return nodeEnv === "production";
}