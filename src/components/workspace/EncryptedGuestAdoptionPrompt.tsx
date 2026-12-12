"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  getPendingEncryptedGuestAdoption,
  resolveEncryptedGuestAdoptionConsent,
  subscribeEncryptedGuestAdoption,
} from "@/lib/account/guest-adoption-consent";

/**
 * Blocks silent guest → account adoption when encryption unlock is required
 * (guest encrypted, destination encrypted, or both) until the user consents
 * or chooses to skip adoption.
 */
export function EncryptedGuestAdoptionPrompt() {
  const [pending, setPending] = useState(() => getPendingEncryptedGuestAdoption());
  const [passphrase, setPassphrase] = useState("");
  const [destinationPassphrase, setDestinationPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeEncryptedGuestAdoption(() => {
      setPending(getPendingEncryptedGuestAdoption());
      setError(null);
    });
  }, []);

  if (!pending) {
    return null;
  }

  const needsGuest = pending.needsGuestPassphrase;
  const needsDest = pending.needsDestinationPassphrase;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--espresso)]/40 px-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="encrypted-guest-adoption-title"
    >
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-5 shadow-lg">
        <h2
          id="encrypted-guest-adoption-title"
          className="text-[15px] font-semibold text-[var(--text-strong)]"
        >
          Adopt local vault?
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-muted)]">
          {needsGuest && needsDest
            ? "This device has an encrypted guest vault and your signed-in account is also encrypted. Unlock both with their passphrases to reseal guest notes under your account."
            : needsGuest
              ? "This device has an encrypted guest vault. Adopting reseals notes under your signed-in account."
              : "Your signed-in account is encrypted. Unlock it to import guest notes under your account key."}{" "}
          Skip to keep the guest vault isolated (nothing is deleted).
        </p>
        {needsGuest ? (
          <label className="mt-4 block text-[12px] font-medium text-[var(--text-strong)]">
            Guest vault passphrase
            <input
              type="password"
              autoComplete="current-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-[13px]"
            />
          </label>
        ) : null}
        {needsDest ? (
          <label className="mt-3 block text-[12px] font-medium text-[var(--text-strong)]">
            Account vault passphrase
            <input
              type="password"
              autoComplete="current-password"
              value={destinationPassphrase}
              onChange={(event) => setDestinationPassphrase(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-[13px]"
            />
          </label>
        ) : null}
        {error ? (
          <p className="mt-2 text-[12px] text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              resolveEncryptedGuestAdoptionConsent({ decision: "skip" });
              setPassphrase("");
              setDestinationPassphrase("");
            }}
          >
            Keep guest separate
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              try {
                resolveEncryptedGuestAdoptionConsent({
                  decision: "adopt_encrypted",
                  ...(needsGuest ? { passphrase } : {}),
                  ...(needsDest
                    ? { destinationPassphrase }
                    : {}),
                });
                setPassphrase("");
                setDestinationPassphrase("");
              } catch (err) {
                setError(
                  err instanceof Error
                    ? err.message
                    : "Passphrase required to adopt",
                );
              }
            }}
          >
            Adopt vault
          </Button>
        </div>
      </div>
    </div>
  );
}
