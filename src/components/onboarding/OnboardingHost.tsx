"use client";

import { useEffect, useState } from "react";
import { OnboardingDialog } from "./OnboardingDialog";
import {
  ONBOARDING_GUIDE_REQUEST_KEY,
  ONBOARDING_STORAGE_KEY,
  readOnboardingRecord,
  shouldShowOnboardingOnLoad,
} from "@/lib/onboarding/onboarding-state";

function readInitialOnboardingUi(): { open: boolean; stepIndex: number } {
  if (typeof window === "undefined") {
    return { open: false, stepIndex: 0 };
  }
  const record = readOnboardingRecord();
  const open = shouldShowOnboardingOnLoad();
  return {
    open,
    stepIndex: record.status === "incomplete" ? record.stepIndex : 0,
  };
}

export function OnboardingHost() {
  const [{ open, stepIndex }, setUi] = useState(readInitialOnboardingUi);
  const [choices, setChoices] = useState(() => readOnboardingRecord().choices);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (
        event.key !== ONBOARDING_GUIDE_REQUEST_KEY &&
        event.key !== ONBOARDING_STORAGE_KEY
      ) {
        return;
      }
      const record = readOnboardingRecord();
      setChoices(record.choices);
      if (shouldShowOnboardingOnLoad()) {
        setUi({
          open: true,
          stepIndex: record.status === "incomplete" ? record.stepIndex : 0,
        });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return (
    <OnboardingDialog
      key={open ? `open-${stepIndex}` : "closed"}
      open={open}
      initialStepIndex={stepIndex}
      initialChoices={choices}
      onClose={() => setUi((prev) => ({ ...prev, open: false }))}
    />
  );
}