import Link from "next/link";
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
      <Link
        href={gate.settingsUrl}
        className="mt-2 inline-block font-medium text-[var(--brand-deep)] underline-offset-2 hover:underline"
        data-testid={signInRequired ? "sign-in-required-cta" : undefined}
      >
        {signInRequired ? "Sign in" : "Open inference settings"}
      </Link>
    </div>
  );
}
