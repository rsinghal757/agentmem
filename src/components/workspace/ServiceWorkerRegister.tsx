"use client";

import { useEffect } from "react";
import { SW_BUILD_ID } from "@/lib/pwa/generated-sw-build-id";
import {
  clearAgentmemServiceWorkerCaches,
  shouldClearSwCacheOnUserChange,
  shouldRegisterServiceWorker,
} from "@/lib/pwa/cache-client";

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!shouldRegisterServiceWorker()) {
      return;
    }
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    void navigator.serviceWorker
      .register(`/sw.js?build=${encodeURIComponent(SW_BUILD_ID)}`, { scope: "/" })
      .catch((error) => {
        console.warn("[PWA] Service worker registration failed:", error);
      });
  }, []);

  return null;
}

/** Clears SW caches when Clerk session ends or a different user signs in. */
export function ServiceWorkerCacheLifecycle({ userId }: { userId: string | null }) {
  useEffect(() => {
    if (!shouldRegisterServiceWorker()) {
      return;
    }

    const storageKey = "agentmem:sw-cache-user";
    const previousRaw = sessionStorage.getItem(storageKey);
    const hasRecordedSession = previousRaw !== null;
    const previousUserId = previousRaw === "" ? null : previousRaw;
    const nextUserId = userId;

    if (shouldClearSwCacheOnUserChange(previousUserId, nextUserId, hasRecordedSession)) {
      void clearAgentmemServiceWorkerCaches();
    }

    sessionStorage.setItem(storageKey, nextUserId ?? "");
  }, [userId]);

  return null;
}