"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useVaultSearch } from "@/hooks/useVaultSearch";
import { buildOfflineVaultHref, buildVaultHref } from "@/lib/vault/links";

export function VaultCommandPalette({
  offlineMode = false,
}: {
  offlineMode?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { results, isLoading } = useVaultSearch(query, "fulltext", 12);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const isPalette =
        (event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey);
      if (!isPalette) return;
      event.preventDefault();
      setOpen((value) => !value);
      setQuery("");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const hint = useMemo(
    () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
      ? "⌘K"
      : "Ctrl+K"),
    [],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-[var(--espresso)]/35 px-4 pt-[12vh] backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Search vault"
      onClick={() => {
        setQuery("");
        setOpen(false);
      }}
    >
      <div
        className="sq-card w-full max-w-lg overflow-hidden border border-border bg-card shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="h-4 w-4 text-[var(--text-faint)]" strokeWidth={1.5} />
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search titles, paths, headings, tags, and bodies…"
            aria-label="Search vault notes"
            className="h-8 w-full bg-transparent text-[14px] text-[var(--text-strong)] outline-none placeholder:text-[var(--text-faint)]"
          />
          <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-[10px] text-[var(--text-faint)] sm:inline">
            {hint}
          </kbd>
        </div>
        <div className="max-h-[min(50vh,360px)] overflow-y-auto p-1.5">
          {!query.trim() ? (
            <p className="px-2 py-6 text-center text-[12px] text-[var(--text-faint)]">
              Local full-text search · no network required
            </p>
          ) : isLoading ? (
            <p className="px-2 py-6 text-center text-[12px] text-[var(--text-faint)]">
              Searching…
            </p>
          ) : results.length === 0 ? (
            <p className="px-2 py-6 text-center text-[12px] text-[var(--text-faint)]">
              No matches
            </p>
          ) : (
            <ul className="space-y-0.5">
              {results.map((result) => {
                const title =
                  result.title ||
                  result.path.split("/").pop()?.replace(/\.md$/, "") ||
                  result.path;
                return (
                  <li key={result.path}>
                    <button
                      type="button"
                      className="sq-control focus-ring flex w-full flex-col items-start gap-0.5 px-2.5 py-2 text-left outline-none hover:bg-[var(--surface-hover)]"
                      onClick={() => {
                        const href = offlineMode
                          ? buildOfflineVaultHref(result.path)
                          : buildVaultHref(result.path);
                        setQuery("");
                        setOpen(false);
                        router.push(href);
                      }}
                    >
                      <span className="text-[13px] font-medium text-[var(--text-strong)]">
                        {title}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--text-faint)]">
                        {result.path}
                      </span>
                      {result.snippet ? (
                        <span className="line-clamp-2 text-[12px] text-[var(--text-muted)]">
                          {result.snippet}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
