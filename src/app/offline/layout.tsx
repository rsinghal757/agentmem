/** Offline shell must not depend on authenticated workspace layouts. */
export const dynamic = "force-static";

export default function OfflineLayout({ children }: { children: React.ReactNode }) {
  return <div className="h-full min-h-0 w-full overflow-hidden">{children}</div>;
}