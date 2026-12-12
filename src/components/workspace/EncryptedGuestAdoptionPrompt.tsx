"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  getPendingEncryptedGuestAdoption,
  resolveEncryptedGuestAdoptionConsent,
  subscribeEncryptedGuestAdoption,
} from "@/lib/account/guest-adoption-consent";

/**
 * Blocks silent encrypted guest → account adoption until the user consents
 * (and supplies the guest vault passphrase) or chooses to skip adoption.
 */
export function EncryptedGuestAdoptionPrompt() {
  const [pending, setPending] = useState(() => getPendingEncryptedGuestAdoption());
  const [passphrase, setPassphrase] = useState("");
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
          Adopt encrypted local vault?
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-muted)]">
          This device has an encrypted guest vault. Adopting reseals notes under your
          signed-in account. Skip to keep the guest vault isolated (nothing is deleted).
        </p>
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
                  passphrase,
                });
                setPassphrase("");
              } catch (err) {
                setError(
                  err instanceof Error ? err.message : "Passphrase required to adopt",
                );
              }
            }}
          >
            Adopt encrypted vault
          </Button>
        </div>
      </div>
    </div>
  );
}
