import { OfflineWorkspaceShell } from "@/components/workspace/OfflineWorkspaceShell";

/** User-agnostic offline workspace (precached; no per-user server HTML). */
export const dynamic = "force-static";

export default function OfflineWorkspacePage() {
  return <OfflineWorkspaceShell />;
}