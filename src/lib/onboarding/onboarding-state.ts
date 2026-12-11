import type { VaultPersistenceMode } from "@/lib/vault/client/mode";

export const ONBOARDING_STORAGE_KEY = "agentmem:onboarding-v1";
export const ONBOARDING_GUIDE_REQUEST_KEY = "agentmem:onboarding-reopen";

export type OnboardingStepId =
  | "welcome"
  | "workspace-mode"
  | "identity"
  | "privacy-sync"
  | "inference-permissions"
  | "finish";

export const ONBOARDING_STEP_ORDER: OnboardingStepId[] = [
  "welcome",
  "workspace-mode",
  "identity",
  "privacy-sync",
  "inference-permissions",
  "finish",
];

export type OnboardingChoices = {
  preferredMode?: VaultPersistenceMode;
  acknowledgedLocalAgent?: boolean;
  skipNostrForNow?: boolean;
  skipEncryptionForNow?: boolean;
  skipRelaySyncForNow?: boolean;
  skipInferenceForNow?: boolean;
};

export type OnboardingRecordV1 = {
  version: 1;
  status: "incomplete" | "completed" | "dismissed";
  stepIndex: number;
  choices: OnboardingChoices;
  completedAt?: string;
  dismissedAt?: string;
};

function persistenceStorage(): Storage | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function defaultOnboardingRecord(): OnboardingRecordV1 {
  return {
    version: 1,
    status: "incomplete",
    stepIndex: 0,
    choices: {},
  };
}

export function parseOnboardingRecord(raw: string | null): OnboardingRecordV1 | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OnboardingRecordV1>;
    if (parsed.version !== 1 || !parsed.status) {
      return null;
    }
    const stepIndex =
      typeof parsed.stepIndex === "number" && Number.isFinite(parsed.stepIndex)
        ? Math.max(0, Math.min(parsed.stepIndex, ONBOARDING_STEP_ORDER.length - 1))
        : 0;
    return {
      version: 1,
      status: parsed.status,
      stepIndex,
      choices: parsed.choices ?? {},
      completedAt: parsed.completedAt,
      dismissedAt: parsed.dismissedAt,
    };
  } catch {
    return null;
  }
}

export function readOnboardingRecord(): OnboardingRecordV1 {
  const storage = persistenceStorage();
  if (!storage) {
    return defaultOnboardingRecord();
  }
  return parseOnboardingRecord(storage.getItem(ONBOARDING_STORAGE_KEY)) ?? defaultOnboardingRecord();
}

export function writeOnboardingRecord(record: OnboardingRecordV1): void {
  persistenceStorage()?.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(record));
}

export function resetOnboardingForTests(): void {
  persistenceStorage()?.removeItem(ONBOARDING_STORAGE_KEY);
  persistenceStorage()?.removeItem(ONBOARDING_GUIDE_REQUEST_KEY);
}

export function requestOnboardingGuide(): void {
  persistenceStorage()?.setItem(ONBOARDING_GUIDE_REQUEST_KEY, String(Date.now()));
}

export function consumeOnboardingGuideRequest(): boolean {
  const storage = persistenceStorage();
  if (!storage) {
    return false;
  }
  const pending = storage.getItem(ONBOARDING_GUIDE_REQUEST_KEY);
  if (!pending) {
    return false;
  }
  storage.removeItem(ONBOARDING_GUIDE_REQUEST_KEY);
  return true;
}

export function shouldShowOnboardingOnLoad(): boolean {
  if (consumeOnboardingGuideRequest()) {
    return true;
  }
  const record = readOnboardingRecord();
  return record.status === "incomplete";
}

export function completeOnboarding(choices: OnboardingChoices): OnboardingRecordV1 {
  const record: OnboardingRecordV1 = {
    version: 1,
    status: "completed",
    stepIndex: ONBOARDING_STEP_ORDER.length - 1,
    choices,
    completedAt: new Date().toISOString(),
  };
  writeOnboardingRecord(record);
  return record;
}

export function dismissOnboarding(choices: OnboardingChoices, stepIndex: number): OnboardingRecordV1 {
  const record: OnboardingRecordV1 = {
    version: 1,
    status: "dismissed",
    stepIndex,
    choices,
    dismissedAt: new Date().toISOString(),
  };
  writeOnboardingRecord(record);
  return record;
}

export function saveOnboardingProgress(
  stepIndex: number,
  choices: OnboardingChoices,
): OnboardingRecordV1 {
  const record: OnboardingRecordV1 = {
    version: 1,
    status: "incomplete",
    stepIndex,
    choices,
  };
  writeOnboardingRecord(record);
  return record;
}

export function onboardingStepIdAt(index: number): OnboardingStepId {
  return ONBOARDING_STEP_ORDER[index] ?? "welcome";
}