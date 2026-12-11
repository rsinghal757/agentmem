"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  readOnboardingRecord,
  requestOnboardingGuide,
} from "@/lib/onboarding/onboarding-state";

export function SetupGuideSettings() {
  const [statusLine, setStatusLine] = useState<string | null>(null);

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-[15px] font-medium text-[var(--text-strong)]">Setup guide</h2>
      <p className="mt-1 text-[13px] text-[var(--text-muted)]">
        Reopen the first-run walkthrough for workspace mode, identity, privacy, sync, and inference
        choices.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        onClick={() => {
          requestOnboardingGuide();
          const record = readOnboardingRecord();
          setStatusLine(
            record.status === "completed"
              ? "Guide queued — open the desk or vault to continue setup."
              : "Guide opened when you return to the workspace shell.",
          );
        }}
      >
        Open setup guide
      </Button>
      {statusLine ? (
        <p className="mt-2 text-[12px] text-[var(--text-faint)]" role="status">
          {statusLine}
        </p>
      ) : null}
    </section>
  );
}