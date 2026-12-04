import { WorkspaceLayoutClient } from "@/components/workspace/WorkspaceLayoutClient";

/** Auth-dependent workspace; skip static prerender when Clerk keys are absent at build time. */
export const dynamic = "force-dynamic";

/**
 * Holds the workspace chrome for every signed-in route, so the notes rail and
 * the agent dock survive navigation between the desk, a note, and the graph.
 */
export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <WorkspaceLayoutClient>{children}</WorkspaceLayoutClient>;
}