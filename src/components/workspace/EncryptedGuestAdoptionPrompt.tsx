"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  EncryptedGuestAdoptionFailure,
  PendingEncryptedGuestAdoption,
} from "@/lib/account/guest-adoption-consent";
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

  const failure = pending.failure ?? null;
  const isRollbackConflict = failure?.code === "rollback_conflict";
  const needsGuest = pending.needsGuestPassphrase;
  const needsDest = pending.needsDestinationPassphrase && !isRollbackConflict;
  const retainedGuestKey = Boolean(
    failure?.rollbackConflicts.some(
      (c) => c.kind === "encryption_binding_retained",
    ),
  );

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
          {isRollbackConflict
            ? "Adoption rolled back with conflicts"
            : "Adopt local vault?"}
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-muted)]">
          {isRollbackConflict
            ? describeRollbackConflictBody(failure, retainedGuestKey)
            : describeConsentBody(pending)}{" "}
          {!isRollbackConflict
            ? "Skip to keep the guest vault isolated (nothing is deleted)."
            : null}
        </p>
        {isRollbackConflict ? (
          <RollbackConflictDetails failure={failure!} />
        ) : null}
        {failure && !isRollbackConflict ? (
          <p className="mt-3 text-[12px] text-destructive" role="alert">
            Adoption failed ({failure.code}): {failure.message}
          </p>
        ) : null}
        {needsGuest && !isRollbackConflict ? (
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
          {!isRollbackConflict ? (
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
          ) : null}
        </div>
      </div>
    </div>
  );
}

function describeConsentBody(pending: PendingEncryptedGuestAdoption): string {
  const needsGuest = pending.needsGuestPassphrase;
  const needsDest = pending.needsDestinationPassphrase;
  if (needsGuest && needsDest) {
    return "This device has an encrypted guest vault and your signed-in account is also encrypted. Unlock both with their passphrases to reseal guest notes under your account.";
  }
  if (needsGuest) {
    return "This device has an encrypted guest vault. Adopting reseals notes under your signed-in account.";
  }
  return "Your signed-in account is encrypted. Unlock it to import guest notes under your account key.";
}

/** Exported for unit tests — copy used when rollback left conflicts. */
export function describeRollbackConflictBody(
  failure: EncryptedGuestAdoptionFailure,
  retainedGuestKey: boolean,
): string {
  const passphraseHint = retainedGuestKey
    ? "Any encryption that was kept still unlocks with the guest vault passphrase (not a separate account passphrase)."
    : "Review the conflicts below before continuing. Guest source data was left untouched.";
  return `Adoption could not finish cleanly (${failure.code}). ${passphraseHint}`;
}

function RollbackConflictDetails({
  failure,
}: {
  failure: EncryptedGuestAdoptionFailure;
}) {
  const lines = failure.rollbackConflicts.map((conflict) => {
    const target =
      conflict.path ??
      conflict.noteId ??
      conflict.revisionId ??
      conflict.kind;
    return `${conflict.kind}: ${target} — ${conflict.reason}`;
  });
  return (
    <div className="mt-3 space-y-2" data-testid="rollback-conflict-details">
      <p className="text-[12px] font-medium text-[var(--text-strong)]">
        Conflicted notes / bindings
      </p>
      {lines.length > 0 ? (
        <ul className="list-disc space-y-1 pl-4 text-[12px] text-[var(--text-muted)]">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] text-[var(--text-muted)]">
          No conflict details were recorded.
        </p>
      )}
      {failure.rollbackConflicts.some(
        (c) => c.kind === "encryption_binding_retained",
      ) ? (
        <p
          className="text-[12px] text-[var(--text-strong)]"
          data-testid="guest-passphrase-hint"
        >
          Use the guest vault passphrase to unlock the encryption that was kept
          on the destination after rollback.
        </p>
      ) : null}
    </div>
  );
}
