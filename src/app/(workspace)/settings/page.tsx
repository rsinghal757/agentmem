import { NostrIdentitySettings } from "@/components/settings/NostrIdentitySettings";
import { NostrRelaySettings } from "@/components/settings/NostrRelaySettings";
import { SettingsNav } from "@/components/settings/SettingsNav";
import { SetupGuideSettings } from "@/components/settings/SetupGuideSettings";
import { VaultEncryptionSettings } from "@/components/settings/VaultEncryptionSettings";
import { VaultRecoveryPanel } from "@/components/settings/VaultRecoveryPanel";
import { WorkspaceModeSettings } from "@/components/settings/WorkspaceModeSettings";

export default function SettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 py-10 sm:px-10">
        <p className="eyebrow">Settings</p>
        <SettingsNav />
        <h1 className="mt-2 font-serif text-3xl font-normal tracking-[-0.02em] text-[var(--text-strong)]">
          Identity &amp; vault
        </h1>
        <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-[var(--text-muted)]">
          Workspace mode, Nostr identity, relay sync, encryption, and recovery. Clerk remains the
          default for hosted access; Nostr linking is optional and verified with a signed challenge.
        </p>
        <div className="mt-8 space-y-8">
          <SetupGuideSettings />
          <WorkspaceModeSettings />
          <NostrIdentitySettings />
          <NostrRelaySettings />
          <VaultEncryptionSettings />
          <VaultRecoveryPanel />
        </div>
      </div>
    </div>
  );
}