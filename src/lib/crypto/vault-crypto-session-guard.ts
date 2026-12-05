import type { VaultKeyRingEntry } from "./note-envelope";
import { VaultLockedError, type UnlockedVaultSession } from "./vault-session";

export function vaultKeyMaterialIsUsable(key: Uint8Array): boolean {
  return key.length > 0 && !key.every((byte) => byte === 0);
}

export function assertVaultKeyMaterialUsable(key: Uint8Array, message?: string): void {
  if (!vaultKeyMaterialIsUsable(key)) {
    throw new VaultLockedError(message ?? "Vault encryption session is locked");
  }
}

export function cloneVaultKeyRing(ring: VaultKeyRingEntry[]): VaultKeyRingEntry[] {
  return ring.map((entry) => ({
    keyId: entry.keyId,
    vaultKey: new Uint8Array(entry.vaultKey),
  }));
}

export function cloneUnlockedVaultSession(session: UnlockedVaultSession): UnlockedVaultSession {
  assertVaultKeyMaterialUsable(session.vaultKey);
  return {
    vaultId: session.vaultId,
    keyId: session.keyId,
    vaultKey: new Uint8Array(session.vaultKey),
    decryptKeyRing: cloneVaultKeyRing(session.decryptKeyRing),
  };
}

export type VaultCryptoEpochAccess = {
  getUnlockedSession: () => UnlockedVaultSession | null;
  getCryptoEpoch: () => number;
};

export class VaultCryptoEpochGuard {
  constructor(private readonly access: VaultCryptoEpochAccess) {}

  begin(): { epoch: number; session: UnlockedVaultSession } {
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError();
    }
    assertVaultKeyMaterialUsable(session.vaultKey);
    return {
      epoch: this.access.getCryptoEpoch(),
      session: cloneUnlockedVaultSession(session),
    };
  }

  assertEpochUnchanged(epoch: number): UnlockedVaultSession {
    if (this.access.getCryptoEpoch() !== epoch) {
      throw new VaultLockedError("Vault encryption session changed during operation");
    }
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError();
    }
    assertVaultKeyMaterialUsable(session.vaultKey);
    return cloneUnlockedVaultSession(session);
  }
}