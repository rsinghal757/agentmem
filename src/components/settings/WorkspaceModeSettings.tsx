"use client";

import { Database, HardDrive } from "lucide-react";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import {
  isLocalVaultFeatureEnabled,
  LOCAL_VAULT_AGENT_NOTICE,
  vaultModeLabel,
} from "@/lib/vault/client/mode";
import { cn } from "@/lib/utils";

export function WorkspaceModeSettings() {
  const { mode, setMode } = useVaultMode();

  if (!isLocalVaultFeatureEnabled()) {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-[15px] font-medium text-[var(--text-strong)]">Workspace mode</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-muted)]">
          This deployment uses hosted storage only. Local IndexedDB vaults are disabled via{" "}
          <code className="text-[12px]">NEXT_PUBLIC_ENABLE_LOCAL_VAULT</code>.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-[15px] font-medium text-[var(--text-strong)]">Workspace mode</h2>
      <p className="mt-1 text-[13px] text-[var(--text-muted)]">
        Choose where your Markdown vault lives. You can export anytime and switch modes when you
        are not editing a note.
      </p>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <ModeCard
          active={mode === "local"}
          icon={HardDrive}
          title="Local-first"
          description="IndexedDB in this browser — works offline immediately."
          onSelect={() => void setMode?.("local")}
        />
        <ModeCard
          active={mode === "hosted"}
          icon={Database}
          title="Hosted"
          description="Clerk account + PostgreSQL on the server."
          onSelect={() => void setMode?.("hosted")}
        />
      </div>
      <p className="mt-3 text-[12px] text-[var(--text-faint)]">
        Active: <span className="font-medium text-[var(--text-muted)]">{vaultModeLabel(mode)}</span>
      </p>
      {mode === "local" ? (
        <p className="mt-3 rounded-md border border-border bg-[var(--paper)]/80 px-3 py-2 text-[12px] leading-snug text-[var(--text-faint)]">
          {LOCAL_VAULT_AGENT_NOTICE}
        </p>
      ) : null}
    </section>
  );
}

function ModeCard({
  active,
  icon: Icon,
  title,
  description,
  onSelect,
}: {
  active: boolean;
  icon: typeof HardDrive;
  title: string;
  description: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex items-start gap-3 rounded-md border px-3 py-3 text-left transition-colors",
        active
          ? "border-[var(--text-strong)]/25 bg-[var(--paper)]"
          : "border-border hover:bg-[var(--paper)]/50",
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand)]" strokeWidth={1.5} />
      <span>
        <span className="block text-[13px] font-medium text-[var(--text-strong)]">{title}</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-[var(--text-muted)]">
          {description}
        </span>
      </span>
    </button>
  );
}