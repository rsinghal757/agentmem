"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { CloudOff } from "lucide-react";
import { NoteRail } from "@/components/workspace/NoteRail";
import { OfflineVaultModeProvider } from "@/components/workspace/OfflineVaultModeProvider";
import { NoteDocument } from "@/components/vault/NoteDocument";
import { buildNoteEditorInstanceKey } from "@/lib/vault/client/note-editor-key";
import { activeVaultPathFromOfflineSearch } from "@/lib/vault/links";
import { isLocalVaultFeatureEnabled } from "@/lib/vault/client/mode";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

function OfflineWorkspaceBody() {
  const searchParams = useSearchParams();
  const { userId, vaultCacheKey } = useVaultMode();
  const notePath = activeVaultPathFromOfflineSearch(searchParams);

  if (!isLocalVaultFeatureEnabled()) {
    return (
      <OfflineMessage>
        Local vault is not enabled in this deployment. Open the app online once with{" "}
        <code className="font-mono text-[12px]">NEXT_PUBLIC_ENABLE_LOCAL_VAULT=true</code>.
      </OfflineMessage>
    );
  }

  if (!userId || !readOfflineVaultUserId()) {
    return (
      <OfflineMessage>
        Sign in once while online so this browser can open your local vault offline.
      </OfflineMessage>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background">
      <aside className="hidden h-full w-[var(--rail-width)] shrink-0 flex-col border-r border-border bg-[var(--surface-rail)] lg:flex">
        <NoteRail offlineMode />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        {notePath ? (
          <NoteDocument
            key={buildNoteEditorInstanceKey(vaultCacheKey, notePath)}
            path={notePath}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-[15px] font-medium text-[var(--text-strong)]">Offline local vault</p>
            <p className="mt-2 max-w-sm text-[13px] leading-relaxed text-[var(--text-faint)]">
              Choose a note from the list. Notes are read and saved in IndexedDB on this device only.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}

function OfflineMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <CloudOff className="h-8 w-8 text-[var(--text-faint)]" strokeWidth={1.5} />
      <p className="max-w-md text-[14px] leading-relaxed text-[var(--text-muted)]">{children}</p>
    </div>
  );
}

export function OfflineWorkspaceShell() {
  return (
    <OfflineVaultModeProvider>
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