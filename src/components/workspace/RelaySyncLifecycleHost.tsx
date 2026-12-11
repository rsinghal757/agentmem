"use client";

import { useEffect } from "react";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/** Keeps relay pull/flush/backfill alive for the whole workspace session. */
export function RelaySyncLifecycleHost() {
  useEffect(() => ensureClientRelaySyncLifecycle(), []);
  return null;
}