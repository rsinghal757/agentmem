"use client";

import { FileText } from "lucide-react";

export function AgentNotesUsedStrip({ paths }: { paths: string[] }) {
  if (paths.length === 0) {
    return null;
  }
  const shown = paths.slice(-6);
  return (
    <div className="shrink-0 border-b border-border px-3 py-1.5">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--text-faint)]">
        <FileText className="h-3 w-3" strokeWidth={1.5} />
        Notes this turn
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {shown.map((path) => (
          <span
            key={path}
            className="max-w-[48%] truncate rounded border border-border bg-[var(--paper)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
            title={path}
          >
            {path.split("/").pop() ?? path}
          </span>
        ))}
      </div>
    </div>
  );
}