import { afterEach, describe, expect, test } from "bun:test";
import {
  effectiveSyncFullReconcileIntervalMs,
  isFullReconciliationDue,
  setSyncFullReconcileIntervalForTests,
  SYNC_FULL_RECONCILE_INTERVAL_MS,
} from "./sync-cursor-types";

describe("full reconciliation schedule", () => {
  afterEach(() => {
    setSyncFullReconcileIntervalForTests(null);
  });

  test("treats missing meta as due immediately", () => {
    expect(isFullReconciliationDue(null, 1_000_000)).toBe(true);
  });

  test("respects interval override in tests", () => {
    setSyncFullReconcileIntervalForTests(60_000);
    expect(effectiveSyncFullReconcileIntervalMs()).toBe(60_000);
    const meta = {
      key: "k",
      userId: "u",
      vaultId: "v",
      kind: "vault_reconcile_meta" as const,
      lastFullReconciliationAt: 0,
      updatedAt: 0,
    };
    expect(isFullReconciliationDue(meta, 61_000)).toBe(true);
    expect(isFullReconciliationDue(meta, 59_000)).toBe(false);
  });

  test("default interval is 24 hours", () => {
    expect(SYNC_FULL_RECONCILE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
});