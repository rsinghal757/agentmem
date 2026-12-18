import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SignInButton } from "@/lib/clerk/clerk-sign-in-button";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import type { InferenceGatePayload } from "@/lib/inference/chat-consent";
import { isSignInRequiredInferenceGate } from "@/lib/inference/sign-in-required-gate";

export function InferenceConsentPrompt({ gate }: { gate: InferenceGatePayload }) {
  const signInRequired = isSignInRequiredInferenceGate(gate);

  return (
    <div
      className="rounded-md border border-border bg-[var(--brand-tint)]/35 px-3 py-2.5 text-[12px] leading-snug text-[var(--text-muted)]"
      role="alert"
      data-testid={signInRequired ? "sign-in-required-gate" : "inference-consent-gate"}
    >
      <p className="font-medium text-[var(--text-strong)]">
        {signInRequired ? "Sign in required" : "Consent required"}
      </p>
      <p className="mt-1">{gate.message}</p>
      {signInRequired ? (
        // Gate only appears when Clerk is configured; match TopBar's SignInButton.
        isClerkPublishableKeyConfigured() ? (
          <SignInButton>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              data-testid="sign-in-required-cta"
            >
              Sign in
            </Button>
          </SignInButton>
        ) : null
      ) : (
        <Link
          href={gate.settingsUrl}
          className="mt-2 inline-block font-medium text-[var(--brand-deep)] underline-offset-2 hover:underline"
        >
          Open inference settings
        </Link>
      )}
    </div>
  );
}
