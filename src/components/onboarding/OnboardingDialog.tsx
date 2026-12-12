"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { SignedIn, SignedOut } from "@clerk/nextjs";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import { isLocalVaultFeatureEnabled } from "@/lib/vault/client/mode";
import {
  ONBOARDING_STEP_ORDER,
  completeOnboarding,
  dismissOnboarding,
  onboardingStepIdAt,
  saveOnboardingProgress,
  type OnboardingChoices,
} from "@/lib/onboarding/onboarding-state";
import { cn } from "@/lib/utils";

export type OnboardingDialogProps = {
  open: boolean;
  initialStepIndex: number;
  initialChoices: OnboardingChoices;
  onClose: () => void;
};

export function OnboardingDialog({
  open,
  initialStepIndex,
  initialChoices,
  onClose,
}: OnboardingDialogProps) {
  const { mode, setMode } = useVaultMode();
  const localVaultEnabled = isLocalVaultFeatureEnabled();
  const [stepIndex, setStepIndex] = useState(initialStepIndex);
  const [choices, setChoices] = useState<OnboardingChoices>(initialChoices);

  const stepId = onboardingStepIdAt(stepIndex);
  const isLast = stepIndex >= ONBOARDING_STEP_ORDER.length - 1;

  const mergeChoices = useCallback((patch: Partial<OnboardingChoices>) => {
    setChoices((prev) => ({ ...prev, ...patch }));
  }, []);

  const dismiss = useCallback(() => {
    dismissOnboarding({ ...choices, preferredMode: choices.preferredMode ?? mode }, stepIndex);
    onClose();
  }, [choices, mode, onClose, stepIndex]);

  const goNext = useCallback(async () => {
    const nextChoices = { ...choices, preferredMode: choices.preferredMode ?? mode };
    if (nextChoices.preferredMode === "local" && localVaultEnabled) {
      await setMode?.("local");
    } else if (nextChoices.preferredMode === "hosted") {
      await setMode?.("hosted");
    }
    if (isLast) {
      completeOnboarding(nextChoices);
      onClose();
      return;
    }
    const nextIndex = stepIndex + 1;
    setStepIndex(nextIndex);
    saveOnboardingProgress(nextIndex, nextChoices);
    setChoices(nextChoices);
  }, [choices, isLast, localVaultEnabled, mode, onClose, setMode, stepIndex]);

  const goBack = useCallback(() => {
    const nextIndex = Math.max(0, stepIndex - 1);
    setStepIndex(nextIndex);
    saveOnboardingProgress(nextIndex, choices);
  }, [choices, stepIndex]);

  const title = useMemo(() => {
    switch (stepId) {
      case "welcome":
        return "Welcome to your sovereign workspace";
      case "workspace-mode":
        return "Choose where your vault lives";
      case "identity":
        return "Identity (optional)";
      case "privacy-sync":
        return "Privacy & sync (optional)";
      case "inference-permissions":
        return "AI inference & agent permissions";
      case "finish":
        return "You are ready to write";
      default:
        return "Setup";
    }
  }, [stepId]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Dismiss setup"
        className="absolute inset-0 bg-[var(--espresso)]/40 backdrop-blur-[2px]"
        onClick={dismiss}
      />
      <div
        role="dialog"
        aria-labelledby="onboarding-title"
        aria-modal="true"
        className="relative z-[81] flex max-h-[min(88vh,640px)] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-border bg-card shadow-[var(--shadow-panel)] sm:rounded-xl"
      >
        <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-faint)]">
              Setup · step {stepIndex + 1} of {ONBOARDING_STEP_ORDER.length}
            </p>
            <h2 id="onboarding-title" className="mt-1 font-serif text-xl text-[var(--text-strong)]">
              {title}
            </h2>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={dismiss}>
            <X className="h-4 w-4" strokeWidth={1.5} />
          </Button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-[13px] text-[var(--text-muted)]">
          {stepId === "welcome" ? (
            <p className="text-[14px] leading-relaxed">
              GizzNote is a Markdown knowledge workspace you can run offline, sync over Nostr, and
              extend with permissioned AI. This guide is optional — skip anytime and reopen it from
              Settings.
            </p>
          ) : null}

          {stepId === "workspace-mode" ? (
            <div className="space-y-2">
              {localVaultEnabled ? (
                <>
                  <ChoiceRow
                    active={choices.preferredMode !== "hosted"}
                    title="Local-first (recommended)"
                    description="Notes in IndexedDB — works offline immediately in this browser."
                    onSelect={() => mergeChoices({ preferredMode: "local" })}
                  />
                  <ChoiceRow
                    active={choices.preferredMode === "hosted"}
                    title="Hosted"
                    description="Sign in with Clerk; vault stored in PostgreSQL on the server."
                    onSelect={() => mergeChoices({ preferredMode: "hosted" })}
                  />
                </>
              ) : (
                <p>This deployment uses hosted storage. Local mode is disabled in this environment.</p>
              )}
            </div>
          ) : null}

          {stepId === "identity" ? (
            <StepList>
              {isClerkPublishableKeyConfigured() ? (
                <>
                  <SignedIn>
                    <li>
                      You are signed in with Clerk — hosted export and settings stay authenticated.
                    </li>
                  </SignedIn>
                  <SignedOut>
                    <li>
                      You can write locally without an account. Sign in from the header when you need
                      hosted features.
                    </li>
                  </SignedOut>
                </>
              ) : (
                <li>
                  This build runs without Clerk. Local guest workspaces and BYOK inference work
                  without an account.
                </li>
              )}
              <li>
                Nostr identity lives in{" "}
                <Link href="/settings" className="text-[var(--brand-deep)] underline-offset-2 hover:underline">
                  Settings → Identity
                </Link>
                . Nothing is connected automatically.
              </li>
            </StepList>
          ) : null}

          {stepId === "privacy-sync" ? (
            <StepList>
              <li>Vault encryption is opt-in and client-side only.</li>
              <li>Relay sync is opt-in — private notes stay ciphertext on relays.</li>
              <li>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={Boolean(choices.skipEncryptionForNow)}
                    onChange={(event) =>
                      mergeChoices({ skipEncryptionForNow: event.target.checked })
                    }
                  />
                  <span>I will configure encryption later.</span>
                </label>
              </li>
              <li>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={Boolean(choices.skipRelaySyncForNow)}
                    onChange={(event) => mergeChoices({ skipRelaySyncForNow: event.target.checked })}
                  />
                  <span>Do not prompt me about relay sync until I open Settings.</span>
                </label>
              </li>
            </StepList>
          ) : null}

          {stepId === "inference-permissions" ? (
            <StepList>
              <li>
                Remote inference receives only the context you permit — review{" "}
                <Link
                  href="/settings/inference"
                  className="text-[var(--brand-deep)] underline-offset-2 hover:underline"
                >
                  Inference settings
                </Link>
                .
              </li>
              <li>
                Agent edits are diffed and undoable — see{" "}
                <Link
                  href="/settings/agent"
                  className="text-[var(--brand-deep)] underline-offset-2 hover:underline"
                >
                  Agent permissions
                </Link>
                .
              </li>
            </StepList>
          ) : null}

          {stepId === "finish" ? (
            <StepList>
              <li>Create notes from the desk or the left rail.</li>
              <li>Export a Markdown ZIP anytime under Portability settings.</li>
              <li>Hosted users can migrate locally without deleting server data.</li>
            </StepList>
          ) : null}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-border px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={dismiss}>
            Skip for now
          </Button>
          <div className="flex gap-2">
            {stepIndex > 0 ? (
              <Button type="button" variant="outline" size="sm" onClick={goBack}>
                Back
              </Button>
            ) : null}
            <Button type="button" size="sm" onClick={() => void goNext()}>
              {isLast ? "Start writing" : "Continue"}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function ChoiceRow({
  active,
  title,
  description,
  onSelect,
}: {
  active: boolean;
  title: string;
  description: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "w-full rounded-md border px-3 py-2.5 text-left transition-colors",
        active
          ? "border-[var(--text-strong)]/25 bg-[var(--paper)]"
          : "border-border hover:bg-[var(--paper)]/50",
      )}
    >
      <span className="block text-[13px] font-medium text-[var(--text-strong)]">{title}</span>
      <span className="mt-0.5 block text-[12px] text-[var(--text-muted)]">{description}</span>
    </button>
  );
}

function StepList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-2 pl-5 leading-relaxed">{children}</ul>;
}