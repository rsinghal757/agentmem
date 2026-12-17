/**
 * Explicit consent gate for adopting a local-guest vault into a Clerk account
 * when either side requires encryption unlock. Never proceeds silently.
 */

import type {
  AdoptionRollbackConflict,
  EncryptedGuestAdoptionErrorCode,
} from "@/lib/account/encrypted-guest-adoption";

export type EncryptedGuestAdoptionDecision = "adopt_encrypted" | "skip";

export type EncryptedGuestAdoptionFailure = {
  code: EncryptedGuestAdoptionErrorCode | "adoption_failed";
  message: string;
  rollbackConflicts: AdoptionRollbackConflict[];
};

export type PendingEncryptedGuestAdoption = {
  guestUserId: string;
  clerkUserId: string;
  needsGuestPassphrase: boolean;
  needsDestinationPassphrase: boolean;
  /** Set when adopt attempt failed; absent on a clean consent prompt. */
  failure?: EncryptedGuestAdoptionFailure;
};

let pending: PendingEncryptedGuestAdoption | null = null;
let decision: EncryptedGuestAdoptionDecision | null = null;
/** Guest vault passphrase supplied with adopt consent (never logged). */
let adoptPassphrase: string | null = null;
/** Destination vault passphrase when the Clerk account is already encrypted. */
let adoptDestinationPassphrase: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeEncryptedGuestAdoption(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPendingEncryptedGuestAdoption(): PendingEncryptedGuestAdoption | null {
  return pending;
}

export function getEncryptedGuestAdoptionDecision(): EncryptedGuestAdoptionDecision | null {
  return decision;
}

export function peekEncryptedGuestAdoptionPassphrase(): string | null {
  return adoptPassphrase;
}

export function peekEncryptedGuestAdoptionDestinationPassphrase(): string | null {
  return adoptDestinationPassphrase;
}

/** Called when sign-in detects a guest/destination pair that needs unlock consent. */
export function beginEncryptedGuestAdoptionPrompt(input: {
  guestUserId: string;
  clerkUserId: string;
  needsGuestPassphrase?: boolean;
  needsDestinationPassphrase?: boolean;
}): void {
  const needsGuestPassphrase = input.needsGuestPassphrase ?? true;
  const needsDestinationPassphrase = input.needsDestinationPassphrase ?? false;
  if (
    pending?.guestUserId === input.guestUserId &&
    pending?.clerkUserId === input.clerkUserId &&
    pending.failure
  ) {
    // Host-sync re-entry after rollback may discover a retained destination
    // binding (needsDestinationPassphrase flips). Keep the published failure
    // so the conflict UI is not replaced by a generic re-prompt.
    if (
      pending.needsGuestPassphrase !== needsGuestPassphrase ||
      pending.needsDestinationPassphrase !== needsDestinationPassphrase
    ) {
      pending = {
        ...pending,
        needsGuestPassphrase,
        needsDestinationPassphrase,
      };
      emit();
    }
    return;
  }
  if (
    pending?.guestUserId === input.guestUserId &&
    pending?.clerkUserId === input.clerkUserId &&
    pending.needsGuestPassphrase === needsGuestPassphrase &&
    pending.needsDestinationPassphrase === needsDestinationPassphrase &&
    pending.failure == null &&
    decision == null
  ) {
    return;
  }
  pending = {
    guestUserId: input.guestUserId,
    clerkUserId: input.clerkUserId,
    needsGuestPassphrase,
    needsDestinationPassphrase,
  };
  decision = null;
  adoptPassphrase = null;
  adoptDestinationPassphrase = null;
  emit();
}

/**
 * Publish an adopt attempt failure into pending state so the UI can show the
 * code / rollback conflicts instead of a silent generic re-prompt.
 */
export function reportEncryptedGuestAdoptionFailure(input: {
  guestUserId: string;
  clerkUserId: string;
  needsGuestPassphrase?: boolean;
  needsDestinationPassphrase?: boolean;
  code: EncryptedGuestAdoptionErrorCode | "adoption_failed";
  message: string;
  rollbackConflicts?: AdoptionRollbackConflict[];
}): void {
  pending = {
    guestUserId: input.guestUserId,
    clerkUserId: input.clerkUserId,
    needsGuestPassphrase: input.needsGuestPassphrase ?? true,
    needsDestinationPassphrase: input.needsDestinationPassphrase ?? false,
    failure: {
      code: input.code,
      message: input.message,
      rollbackConflicts: input.rollbackConflicts ?? [],
    },
  };
  decision = null;
  adoptPassphrase = null;
  adoptDestinationPassphrase = null;
  emit();
}

export function resolveEncryptedGuestAdoptionConsent(input: {
  decision: EncryptedGuestAdoptionDecision;
  passphrase?: string;
  destinationPassphrase?: string;
}): void {
  if (!pending) {
    throw new Error("encrypted_guest_adoption_not_pending");
  }
  if (input.decision === "adopt_encrypted") {
    if (pending.needsGuestPassphrase && !input.passphrase) {
      throw new Error("encrypted_guest_adoption_requires_passphrase");
    }
    if (pending.needsDestinationPassphrase && !input.destinationPassphrase) {
      throw new Error("encrypted_guest_adoption_requires_destination_passphrase");
    }
    adoptPassphrase = input.passphrase ?? null;
    adoptDestinationPassphrase = input.destinationPassphrase ?? null;
  } else {
    adoptPassphrase = null;
    adoptDestinationPassphrase = null;
  }
  // Clear prior failure so a retry is not stuck showing the old conflict.
  if (pending.failure) {
    const { failure: _failure, ...rest } = pending;
    pending = rest;
  }
  decision = input.decision;
  emit();
}

/** Clear gate after successful switch or abort that leaves guest scope. */
export function clearEncryptedGuestAdoptionGate(): void {
  pending = null;
  decision = null;
  adoptPassphrase = null;
  adoptDestinationPassphrase = null;
  emit();
}

/** Test helper */
export function resetEncryptedGuestAdoptionGateForTests(): void {
  clearEncryptedGuestAdoptionGate();
}
