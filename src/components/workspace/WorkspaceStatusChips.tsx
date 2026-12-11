"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Lock, RefreshCw } from "lucide-react";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import { useVaultSessionUnlocked } from "@/lib/vault/client/use-vault-session-unlocked";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import {
  readRelaySyncRuntimeSnapshot,
  subscribeRelaySyncRuntime,
} from "@/lib/nostr/sync/sync-runtime-state";
import { cn } from "@/lib/utils";

export function WorkspaceStatusChips() {
  const { mode } = useVaultMode();
  const unlocked = useVaultSessionUnlocked();
  const encryptionEnabled = getVaultKeySession().isEncryptionEnabled();
  const [snapshot, setSnapshot] = useState(readRelaySyncRuntimeSnapshot);

  useEffect(() => subscribeRelaySyncRuntime(setSnapshot), []);

  const chips: Array<{ key: string; label: string; className: string; icon?: typeof Lock }> = [];

  if (mode === "local") {
    chips.push({
      key: "local",
      label: "Local-first",
      className: "border-[color-mix(in_oklab,var(--brand),transparent_65%)] text-[var(--text-muted)]",
    });
  }

  if (encryptionEnabled && !unlocked) {
    chips.push({
      key: "locked",
      label: "Vault locked",
      className: "border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100",
      icon: Lock,
    });
  }

  if (snapshot.archivedBranchCount > 0) {
    chips.push({
      key: "conflicts",
      label: `${snapshot.archivedBranchCount} conflict${snapshot.archivedBranchCount === 1 ? "" : "s"}`,
      className: "border-destructive/30 bg-destructive/10 text-destructive",
      icon: AlertTriangle,
    });
  } else if (snapshot.phase === "syncing") {
    chips.push({
      key: "syncing",
      label: "Syncing",
      className: "border-border text-[var(--text-faint)]",
      icon: RefreshCw,
    });
  }

  if (chips.length === 0) {
    return null;
  }

  return (
    <div className="hidden items-center gap-1 md:flex" role="status" aria-live="polite">
      {chips.map((chip) => {
        const Icon = chip.icon;
        return (
          <span
            key={chip.key}
            className={cn(
              "flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium",
              chip.className,
            )}
          >
            {Icon ? <Icon className="h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
            {chip.label}
          </span>
        );
      })}
    </div>
  );
}