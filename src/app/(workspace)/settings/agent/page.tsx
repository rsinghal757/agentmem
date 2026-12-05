import Link from "next/link";
import { AgentPermissionsSettingsPanel } from "@/components/settings/AgentPermissionsSettingsPanel";
import { AgentEditAuditPanel } from "@/components/settings/AgentEditAuditPanel";

export default function AgentPermissionsSettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 py-10 sm:px-10">
        <p className="eyebrow">Settings</p>
        <nav className="mb-4 flex flex-wrap gap-3 text-[13px]">
          <Link
            href="/settings"
            className="text-[var(--text-muted)] hover:text-[var(--text-strong)]"
          >
            Identity
          </Link>
          <Link
            href="/settings/inference"
            className="text-[var(--text-muted)] hover:text-[var(--text-strong)]"
          >
            Inference
          </Link>
          <span className="font-medium text-[var(--text-strong)]">Agent permissions</span>
        </nav>
        <h1 className="mt-2 font-serif text-3xl font-normal tracking-[-0.02em] text-[var(--text-strong)]">
          Agent permissions
        </h1>
        <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-[var(--text-muted)]">
          Control what the assistant can read and write in your vault, what context is sent
          to inference providers, and when destructive changes require your approval.
        </p>
        <div className="mt-8 space-y-10">
          <AgentPermissionsSettingsPanel />
          <section>
            <h2 className="text-[15px] font-medium text-[var(--text-strong)]">
              Recent agent edits
            </h2>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              Local audit log with one-click undo to the previous note content.
            </p>
            <div className="mt-4">
              <AgentEditAuditPanel />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}