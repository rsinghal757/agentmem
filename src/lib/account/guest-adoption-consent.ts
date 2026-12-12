/**
 * Explicit consent gate for adopting a local-guest vault into a Clerk account
 * when either side requires encryption unlock. Never proceeds silently.
 */

export type EncryptedGuestAdoptionDecision = "adopt_encrypted" | "skip";

export type PendingEncryptedGuestAdoption = {
  guestUserId: string;
  clerkUserId: string;
  needsGuestPassphrase: boolean;
  needsDestinationPassphrase: boolean;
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
    pending.needsGuestPassphrase === needsGuestPassphrase &&
    pending.needsDestinationPassphrase === needsDestinationPassphrase &&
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
