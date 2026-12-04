import type { InferencePreferencesStorage } from "@/types/inference-preferences";
import { DatabaseInferencePreferencesStorage } from "./database-storage";

let defaultStorage: InferencePreferencesStorage | null = null;

export function getInferencePreferencesStorage(): InferencePreferencesStorage {
  if (!defaultStorage) {
    defaultStorage = new DatabaseInferencePreferencesStorage();
  }
  return defaultStorage;
}

/** Replace process-wide inference preferences storage (tests only). */
export function setInferencePreferencesStorage(
  storage: InferencePreferencesStorage | null,
): void {
  defaultStorage = storage;
}