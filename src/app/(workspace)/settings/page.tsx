import Link from "next/link";
import { NostrIdentitySettings } from "@/components/settings/NostrIdentitySettings";
import { NostrRelaySettings } from "@/components/settings/NostrRelaySettings";
import { VaultEncryptionSettings } from "@/components/settings/VaultEncryptionSettings";
import { VaultRecoveryPanel } from "@/components/settings/VaultRecoveryPanel";

export default function SettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[var(--measure)] px-6 py-10 sm:px-10">
        <p className="eyebrow">Settings</p>
        <nav className="mb-4 flex flex-wrap gap-3 text-[13px]">
          <span className="font-medium text-[var(--text-strong)]">Identity</span>
          <Link
            href="/settings/inference"
            className="text-[var(--text-muted)] hover:text-[var(--text-strong)]"
          >
            Inference
          </Link>
          <Link
            href="/settings/agent"
            className="text-[var(--text-muted)] hover:text-[var(--text-strong)]"
          >
            Agent permissions
          </Link>
        </nav>
        <h1 className="mt-2 font-serif text-3xl font-normal tracking-[-0.02em] text-[var(--text-strong)]">
          Identity
        </h1>
        <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-[var(--text-muted)]">
          Connect a Nostr signer for decentralised identity. Clerk remains the default for hosted
          access; linking is optional and verified with a signed challenge.
        </p>
        <div className="mt-8 space-y-8">
          <NostrIdentitySettings />
          <NostrRelaySettings />
          <VaultEncryptionSettings />
          <VaultRecoveryPanel />
        </div>
      </div>
    </div>
  );
}