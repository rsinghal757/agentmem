"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, CloudOff, Menu } from "lucide-react";
import { NoteRail } from "@/components/workspace/NoteRail";
import { OfflineVaultModeProvider } from "@/components/workspace/OfflineVaultModeProvider";
import { KeylessAccountScopeHost } from "@/components/workspace/KeylessAccountScopeHost";
import { RelaySyncLifecycleHost } from "@/components/workspace/RelaySyncLifecycleHost";
import { V1V2MigrationLifecycleHost } from "@/components/workspace/V1V2MigrationLifecycleHost";
import { V1V2MigrationE2EHooksHost } from "@/components/workspace/V1V2MigrationE2EHooksHost";
import { NoteDocument } from "@/components/vault/NoteDocument";
import { OfflineGraphView } from "@/components/vault/GraphView";
import { VaultCommandPalette } from "@/components/vault/VaultCommandPalette";
import {
  resolveOfflineMobileLayout,
  shouldShowOfflineMobileRail,
} from "@/lib/pwa/offline-shell-layout";
import { buildNoteEditorInstanceKey } from "@/lib/vault/client/note-editor-key";
import { activeVaultPathFromOfflineSearch, buildOfflineVaultHref } from "@/lib/vault/links";
import { isLocalVaultFeatureEnabled } from "@/lib/vault/client/mode";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { startAccountlessLocalWorkspace } from "@/lib/account/local-guest-identity";
import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { cn } from "@/lib/utils";
import { VaultUnlockPanel } from "@/components/vault/VaultUnlockPanel";
import {
  accountHasLocalEncryptionBinding,
  resolveOfflineVaultAccessGate,
} from "@/lib/crypto/offline-encryption-binding";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { useVaultSessionUnlocked } from "@/lib/vault/client/use-vault-session-unlocked";
import { Button } from "@/components/ui/button";

function OfflineWorkspaceBody() {
  const searchParams = useSearchParams();
  const { userId, vaultCacheKey } = useVaultMode();
  const session = getVaultKeySession();
  const vaultUnlocked = useVaultSessionUnlocked();
  const notePath = activeVaultPathFromOfflineSearch(searchParams);
  const graphView = searchParams.get("view") === "graph";
  const graphFocus = searchParams.get("focus") ?? undefined;
  const [railDrawerOpen, setRailDrawerOpen] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  const mobileLayout = resolveOfflineMobileLayout(
    notePath,
    graphView ? railDrawerOpen : !notePath ? true : railDrawerOpen,
    graphView ? "graph" : null,
  );
  const closeMobileRail = () => setRailDrawerOpen(false);

  if (!isLocalVaultFeatureEnabled()) {
    return (
      <OfflineMessage>
        Local vault is not enabled in this deployment. Open the app online once with{" "}
        <code className="font-mono text-[12px]">NEXT_PUBLIC_ENABLE_LOCAL_VAULT=true</code>.
      </OfflineMessage>
    );
  }

  const rememberedUserId = readOfflineVaultUserId();
  if (!userId || !rememberedUserId) {
    return (
      <OfflineMessage>
        <span className="mb-3 block">
          No local vault on this device yet. Start one without an account — notes stay in
          IndexedDB here.
        </span>
        <Button
          type="button"
          size="sm"
          disabled={startingLocal}
          onClick={() => {
            setStartingLocal(true);
            void startAccountlessLocalWorkspace().finally(() => setStartingLocal(false));
          }}
        >
          {startingLocal ? "Opening…" : "Start locally without an account"}
        </Button>
      </OfflineMessage>
    );
  }

  const encryptionBound = accountHasLocalEncryptionBinding(rememberedUserId);
  const accessGate = resolveOfflineVaultAccessGate({
    rememberedUserId,
    activeUserId: getActiveAccountUserId(),
    encryptionEnabledOnActiveSession: session.isEncryptionEnabled(),
    vaultUnlocked,
    rememberedUserHasEncryptionBinding: encryptionBound,
  });

  if (accessGate.status === "bind_required") {
    return (
      <OfflineMessage>
        <span data-testid="offline-encryption-bind-required">
          Encrypted local vault is locked until account encryption binding is ready.
          Re-open the offline workspace once the local scope has rebound.
        </span>
      </OfflineMessage>
    );
  }

  if (accessGate.status === "unlock_required" || (session.isEncryptionEnabled() && !vaultUnlocked)) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 py-10">
        <VaultUnlockPanel
          variant="offline"
          className="w-full max-w-md rounded-lg border border-border bg-card p-6 shadow-sm"
        />
      </div>
    );
  }

  const showMobileRail = shouldShowOfflineMobileRail(mobileLayout);

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-background">
      <aside
        className={cn(
          "hidden h-full w-[var(--rail-width)] shrink-0 flex-col border-r border-border bg-[var(--surface-rail)] lg:flex",
        )}
      >
        <NoteRail offlineMode onNavigate={closeMobileRail} />
      </aside>

      {showMobileRail && (
        <>
          {mobileLayout === "rail-drawer" && (
            <button
              type="button"
              aria-label="Close notes list"
              className="absolute inset-0 z-10 bg-black/30 lg:hidden"
              onClick={closeMobileRail}
            />
          )}
          <aside
            className={cn(
              "flex h-full shrink-0 flex-col border-r border-border bg-[var(--surface-rail)] lg:hidden",
              mobileLayout === "rail" && "w-full flex-1",
              mobileLayout === "rail-drawer" &&
                "absolute left-0 top-0 z-20 w-full max-w-sm shadow-lg",
            )}
          >
            {mobileLayout === "rail-drawer" && (
              <MobileBar>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] text-[var(--text-muted)] hover:bg-muted/60"
                  onClick={closeMobileRail}
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                  Back to note
                </button>
              </MobileBar>
            )}
            <NoteRail offlineMode onNavigate={closeMobileRail} />
          </aside>
        </>
      )}

      {mobileLayout !== "rail" && (
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
          {mobileLayout === "editor" && (
            <MobileBar className="border-b border-border bg-card lg:hidden">
              <button
                type="button"
                aria-label="Open notes list"
                className="inline-flex items-center justify-center rounded-md p-2 text-[var(--text-muted)] hover:bg-muted/60"
                onClick={() => setRailDrawerOpen(true)}
              >
                <Menu className="h-4 w-4" strokeWidth={1.5} />
              </button>
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text-strong)]">
                {graphView ? "Connections" : notePath}
              </span>
            </MobileBar>
          )}
          {graphView ? (
            <OfflineGraphView focusPath={graphFocus} />
          ) : notePath ? (
            <NoteDocument
              key={buildNoteEditorInstanceKey(vaultCacheKey, notePath)}
              path={notePath}
              hrefForNote={buildOfflineVaultHref}
              homeHref="/offline"
            />
          ) : (
            <div className="hidden flex-1 flex-col items-center justify-center px-6 text-center lg:flex">
              <p className="text-[15px] font-medium text-[var(--text-strong)]">
                Offline local vault
              </p>
              <p className="mt-2 max-w-sm text-[13px] leading-relaxed text-[var(--text-faint)]">
                Choose a note from the list. Notes are read and saved in IndexedDB on this device
                only. Full-text search and the Connections graph work offline.
              </p>
            </div>
          )}
        </main>
      )}
      <VaultCommandPalette offlineMode />
    </div>
  );
}

function MobileBar({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-11 shrink-0 items-center gap-2 border-b border-border px-2",
        className,
      )}
    >
      {children}
    </div>
  );
}

function OfflineMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <CloudOff className="h-8 w-8 text-[var(--text-faint)]" strokeWidth={1.5} />
      <div className="max-w-md text-[14px] leading-relaxed text-[var(--text-muted)]">{children}</div>
    </div>
  );
}

export function OfflineWorkspaceShell() {
  return (
    <OfflineVaultModeProvider>
      {/* Bind remembered offline / guest scope before vault IO (cold start / SW cache). */}
      <KeylessAccountScopeHost />
      <RelaySyncLifecycleHost />
      <V1V2MigrationE2EHooksHost />
      <V1V2MigrationLifecycleHost />
      <div className="flex h-full w-full flex-col overflow-hidden">
        <header className="flex h-[var(--topbar-height)] shrink-0 items-center gap-2 border-b border-border bg-card px-3">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-900 dark:text-amber-100">
            <CloudOff className="h-3.5 w-3.5" strokeWidth={1.5} />
            Offline — local vault
          </span>
          <p className="truncate text-[12px] text-[var(--text-faint)]">
            Precached shell · no hosted API required
          </p>
        </header>
        <Suspense
          fallback={
            <p className="p-4 text-[13px] text-[var(--text-faint)]">Opening offline vault…</p>
          }
        >
          <div className="min-h-0 flex-1">
            <OfflineWorkspaceBody />
          </div>
        </Suspense>
      </div>
    </OfflineVaultModeProvider>
  );
}