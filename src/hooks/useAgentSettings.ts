"use client";

import useSWR from "swr";
import type { AgentSettings } from "@/types/agent-permissions";
import { readClientAgentSettings } from "@/lib/agent/permissions/client-storage";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { AGENT_SETTINGS_CHANGED_EVENT } from "@/lib/agent/permissions/agent-settings-events";
import { isAccountlessLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { useEffect } from "react";

export function agentSettingsSwrKey(userId: string | null): string | null {
  return userId ? `agent-settings:${userId}` : null;
}

async function loadAgentSettings(userId: string): Promise<AgentSettings> {
  const local = readClientAgentSettings(userId);
  // Guests never call hosted settings APIs — on-device storage is authoritative.
  if (isAccountlessLocalGuestUserId(userId)) {
    return local;
  }
  try {
    const { acceptanceFetch } = await import("@/lib/acceptance/acceptance-fetch");
    const res = await acceptanceFetch(
      "/api/settings/agent-permissions",
      undefined,
      userId,
    );
    if (!res.ok) {
      return local;
    }
    const data = (await res.json()) as { settings?: AgentSettings };
    return data.settings ?? local;
  } catch {
    return local;
  }
}

/** Live agent permission settings; refreshes on save, focus, and cross-tab storage. */
export function useAgentSettings(userId: string | null) {
  const { data, mutate } = useSWR(
    agentSettingsSwrKey(userId),
    userId ? () => loadAgentSettings(userId) : null,
    { fallbackData: DEFAULT_AGENT_SETTINGS },
  );

  useEffect(() => {
    if (!userId || typeof window === "undefined") {
      return;
    }

    const refresh = () => {
      void mutate(
        async () => {
          const local = readClientAgentSettings(userId);
          if (isAccountlessLocalGuestUserId(userId)) {
            return local;
          }
          try {
            const { acceptanceFetch } = await import(
              "@/lib/acceptance/acceptance-fetch"
            );
            const res = await acceptanceFetch(
              "/api/settings/agent-permissions",
              undefined,
              userId,
            );
            if (res.ok) {
              const json = (await res.json()) as { settings?: AgentSettings };
              return json.settings ?? local;
            }
          } catch {
            // prefer local
          }
          return local;
        },
        { revalidate: false },
      );
    };

    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string }>).detail;
      if (detail?.userId === userId) {
        refresh();
      }
    };

    const onStorage = (event: StorageEvent) => {
      if (
        event.key?.startsWith("agentmem:agent-settings:") ||
        event.key?.startsWith("0xmem.agent.settings.v1")
      ) {
        refresh();
      }
    };

    const onFocus = () => {
      refresh();
    };

    window.addEventListener(AGENT_SETTINGS_CHANGED_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener(AGENT_SETTINGS_CHANGED_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    };
  }, [userId, mutate]);

  return {
    agentSettings: data ?? DEFAULT_AGENT_SETTINGS,
    refreshAgentSettings: mutate,
  };
}
