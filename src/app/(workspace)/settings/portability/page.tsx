import { SettingsNav } from "@/components/settings/SettingsNav";
import { PortabilityMigrationPanel } from "@/components/settings/PortabilityMigrationPanel";

export default function PortabilitySettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 py-10 sm:px-10">
        <p className="eyebrow">Settings</p>
        <SettingsNav />
        <h1 className="mt-2 font-serif text-3xl font-normal tracking-[-0.02em] text-[var(--text-strong)]">
          Portability &amp; migration
        </h1>
        <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-[var(--text-muted)]">
          Export Markdown backups, import Obsidian vaults into local storage, and copy hosted data
          into IndexedDB without deleting server records.
        </p>
        <div className="mt-8">
          <PortabilityMigrationPanel />
        </div>
      </div>
    </div>
  );
}