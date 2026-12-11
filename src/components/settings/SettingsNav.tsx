"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export const SETTINGS_NAV_LINKS = [
  { href: "/settings", label: "Identity & vault" },
  { href: "/settings/inference", label: "Inference" },
  { href: "/settings/agent", label: "Agent permissions" },
  { href: "/settings/portability", label: "Portability & migration" },
] as const;

export function SettingsNavPresentation({ pathname }: { pathname: string }) {
  return (
    <nav
      aria-label="Settings sections"
      className="mb-4 flex flex-wrap gap-x-3 gap-y-1 text-[13px]"
    >
      {SETTINGS_NAV_LINKS.map((link) => {
        const active =
          link.href === "/settings"
            ? pathname === "/settings"
            : pathname.startsWith(link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            className={cn(
              active
                ? "font-medium text-[var(--text-strong)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-strong)]",
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function SettingsNav() {
  const pathname = usePathname();
  return <SettingsNavPresentation pathname={pathname} />;
}