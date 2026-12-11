import { describe, expect, test, beforeEach } from "bun:test";
import {
  ONBOARDING_GUIDE_REQUEST_KEY,
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_STEP_ORDER,
  completeOnboarding,
  consumeOnboardingGuideRequest,
  defaultOnboardingRecord,
  dismissOnboarding,
  readOnboardingRecord,
  requestOnboardingGuide,
  resetOnboardingForTests,
  saveOnboardingProgress,
  shouldShowOnboardingOnLoad,
} from "./onboarding-state";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("onboarding state", () => {
  beforeEach(() => {
    const storage = memoryStorage();
    Object.assign(globalThis as object, { localStorage: storage });
    resetOnboardingForTests();
  });

  test("defaults to incomplete step zero", () => {
    expect(readOnboardingRecord()).toEqual(defaultOnboardingRecord());
    expect(shouldShowOnboardingOnLoad()).toBe(true);
  });

  test("persists step transitions", () => {
    saveOnboardingProgress(2, { preferredMode: "local" });
    const record = readOnboardingRecord();
    expect(record.status).toBe("incomplete");
    expect(record.stepIndex).toBe(2);
    expect(record.choices.preferredMode).toBe("local");
  });

  test("complete and dismiss stop nagging on reload", () => {
    completeOnboarding({ preferredMode: "local" });
    expect(shouldShowOnboardingOnLoad()).toBe(false);
    expect(readOnboardingRecord().status).toBe("completed");

    resetOnboardingForTests();
    dismissOnboarding({}, 1);
    expect(shouldShowOnboardingOnLoad()).toBe(false);
    expect(readOnboardingRecord().status).toBe("dismissed");
  });

  test("settings reopen flag shows guide once", () => {
    completeOnboarding({});
    requestOnboardingGuide();
    expect(globalThis.localStorage.getItem(ONBOARDING_GUIDE_REQUEST_KEY)).not.toBeNull();
    expect(shouldShowOnboardingOnLoad()).toBe(true);
    expect(consumeOnboardingGuideRequest()).toBe(false);
  });

  test("stored JSON round-trips through parse", () => {
    const payload = {
      version: 1,
      status: "incomplete",
      stepIndex: ONBOARDING_STEP_ORDER.length + 5,
      choices: { skipNostrForNow: true },
    };
    globalThis.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(payload));
    const record = readOnboardingRecord();
    expect(record.stepIndex).toBe(ONBOARDING_STEP_ORDER.length - 1);
    expect(record.choices.skipNostrForNow).toBe(true);
  });
});