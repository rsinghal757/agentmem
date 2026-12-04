export type VaultEditGuard = {
  hasUnsavedEdits: () => boolean;
  saveToBoundVault: () => Promise<boolean>;
  discardEdits: () => void;
};

let activeVaultEditGuard: VaultEditGuard | null = null;

export function setVaultEditGuard(guard: VaultEditGuard | null): void {
  activeVaultEditGuard = guard;
}

export function getVaultEditGuard(): VaultEditGuard | null {
  return activeVaultEditGuard;
}