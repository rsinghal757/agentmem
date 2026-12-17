"use client";

import { useEffect } from "react";
import { installV1V2MigrationE2EHooks } from "@/lib/vault/client/v1-v2-migration-e2e-hooks";

/**
 * Installs `window.__agentmemE2E` when NEXT_PUBLIC_E2E_HARDENING_V1V2=1.
 * Kept separate from {@link V1V2MigrationLifecycleHost} so interrupt/seed hooks
 * remain available even if the lifecycle host is temporarily unmounted in a
 * wiring regression proof.
 */
export function V1V2MigrationE2EHooksHost() {
  useEffect(() => {
    installV1V2MigrationE2EHooks();
  }, []);
  return null;
}
