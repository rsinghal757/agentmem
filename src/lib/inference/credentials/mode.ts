import type { InferenceCredentialMode } from "@/types/inference-credentials";

export const INFERENCE_MODE_STORAGE_KEY = "0xmem.inference.mode.v1";

export type InferenceModeStorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function readInferenceCredentialMode(
  driver: InferenceModeStorageDriver | null | undefined,
): InferenceCredentialMode {
  if (!driver) return "hosted";
  const raw = driver.getItem(INFERENCE_MODE_STORAGE_KEY);
  return raw === "byok" ? "byok" : "hosted";
}

export function writeInferenceCredentialMode(
  driver: InferenceModeStorageDriver,
  mode: InferenceCredentialMode,
): void {
  driver.setItem(INFERENCE_MODE_STORAGE_KEY, mode);
}

export function clearInferenceCredentialMode(
  driver: InferenceModeStorageDriver,
): void {
  driver.removeItem(INFERENCE_MODE_STORAGE_KEY);
}
