"use client";

import Link from "next/link";
import { FileText } from "lucide-react";
import type { VaultSearchResult } from "@/types/vault";
import { buildOfflineVaultHref, buildVaultHref } from "@/lib/vault/links";
import { cn } from "@/lib/utils";

export function VaultSearchResults({
  results,
  isLoading,
  query,
  offlineMode = false,
  activePath,
  onNavigate,
}: {
  results: VaultSearchResult[];
  isLoading: boolean;
  query: string;
  offlineMode?: boolean;
  activePath?: string;
  onNavigate?: () => void;
}) {
  const trimmed = query.trim();

  if (isLoading) {
    return (
      <p className="px-2 py-4 text-[12px] text-[var(--text-faint)]">Searching vault…</p>
    );
  }

  if (results.length === 0) {
    return (
      <p className="px-2 py-6 text-[12px] leading-relaxed text-[var(--text-faint)]">
        No full-text matches for “{trimmed}”.
      </p>
    );
  }

  return (
    <div className="space-y-1 pb-2" role="listbox" aria-label="Full-text search results">
      {results.map((result) => {
        const href = offlineMode
          ? buildOfflineVaultHref(result.path)
          : buildVaultHref(result.path);
        const isActive = activePath === result.path;
        const title =
          result.title || result.path.split("/").pop()?.replace(/\.md$/, "") || result.path;

        return (
          <Link
            key={result.path}
            href={href}
            role="option"
            aria-selected={isActive}
            onClick={onNavigate}
            className={cn(
              "sq-control focus-ring block px-2 py-2 outline-none",
              isActive
                ? "bg-[var(--brand-tint)] text-[var(--brand-deep)]"
                : "text-[var(--text-strong)] hover:bg-[var(--surface-hover)]",
            )}
          >
            <span className="flex items-start gap-2">
              <FileText
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-faint)]"
                strokeWidth={1.5}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{title}</span>
                <span className="mt-0.5 block truncate font-mono text-[11px] text-[var(--text-faint)]">
                  {result.path}
                </span>
                {result.snippet ? (
                  <span className="mt-1 block text-[12px] leading-snug text-[var(--text-muted)]">
                    {result.snippet}
                  </span>
                ) : null}
              </span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
