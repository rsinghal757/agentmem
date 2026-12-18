"use client";

import { useState } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getVaultKeySession } from "@/lib/crypto/vault-session";

export type VaultUnlockPanelProps = {
  /** Called after a successful unlock (passphrase cleared by default). */
  onUnlocked?: () => void;
  /** Offline shell vs settings card copy tweaks. */
  variant?: "settings" | "offline";
  className?: string;
};

/** In-flight unlock work — set synchronously on Unlock click so tests can await it. */
let lastUnlockPromise: Promise<void> | null = null;

/** Test seam: await the Unlock handler instead of polling session/UI state. */
export function getLastVaultUnlockPromiseForTests(): Promise<void> | null {
  return lastUnlockPromise;
}

/**
 * Passphrase unlock for the in-memory vault key session (Web Crypto unwrap only; no network).
 */
export function VaultUnlockPanel({
  onUnlocked,
  variant = "settings",
  className,
}: VaultUnlockPanelProps) {
  const session = getVaultKeySession();
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUnlock() {
    const work = (async () => {
      setBusy(true);
      setError(null);
      try {
        await session.unlock(passphrase);
        setPassphrase("");
        onUnlocked?.();
      } catch {
        setError("Incorrect passphrase.");
      } finally {
        setBusy(false);
      }
    })();
    // Assign before any await so click handlers can observe the promise sync.
    lastUnlockPromise = work;
    await work;
  }

  const title =
    variant === "offline" ? "Unlock encrypted vault" : "Unlock vault encryption";
  const description =
    variant === "offline"
      ? "Your notes are stored encrypted on this device. Enter your vault passphrase to read and edit offline."
      : "Enter your vault passphrase to decrypt notes in this browser session.";

  return (
    <div className={className} data-testid="vault-unlock-panel">
      <div className="flex flex-col gap-3">
        <div>
          <p className="flex items-center gap-2 text-[15px] font-medium text-[var(--text-strong)]">
            <Lock className="h-4 w-4" aria-hidden />
            {title}
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
            {description}
          </p>
        </div>
        {error ? (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        ) : null}
        <Input
          type="password"
          placeholder="Vault passphrase"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          autoComplete="current-password"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) {
              void handleUnlock();
            }
          }}
        />
        <Button disabled={busy} onClick={() => void handleUnlock()}>
          Unlock
        </Button>
      </div>
    </div>
  );
}