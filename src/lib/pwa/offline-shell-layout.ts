/** Mobile layout for the offline workspace (viewport below lg). */
export type OfflineMobileLayout = "rail" | "editor" | "rail-drawer";

export function resolveOfflineMobileLayout(
  notePath: string | undefined,
  railOpen: boolean,
  view?: string | null,
): OfflineMobileLayout {
  if (view === "graph") {
    return railOpen ? "rail-drawer" : "editor";
  }
  if (!notePath) {
    return "rail";
  }
  if (railOpen) {
    return "rail-drawer";
  }
  return "editor";
}

export function shouldShowOfflineMobileRail(layout: OfflineMobileLayout): boolean {
  return layout === "rail" || layout === "rail-drawer";
}