"use client";

import { useEffect, useState } from "react";
import { CloudOff } from "lucide-react";
import { cn } from "@/lib/utils";

export function OfflineIndicator() {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (online) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1",
        "text-[11px] font-medium text-amber-900 dark:text-amber-100",
      )}
      role="status"
      title="Network unavailable — local vault notes remain editable in this browser."
    >
      <CloudOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
      <span className="hidden sm:inline">Offline</span>
    </div>
  );
}