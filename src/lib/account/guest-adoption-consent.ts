/**
 * Explicit consent gate for adopting an encrypted local-guest vault into a
 * Clerk account. Encrypted adoption never proceeds silently.
 */

export type EncryptedGuestAdoptionDecision = "adopt_encrypted" | "skip";

export type PendingEncryptedGuestAdoption = {
  guestUserId: string;
  clerkUserId: string;
};

let pending: PendingEncryptedGuestAdoption | null = null;
let decision: EncryptedGuestAdoptionDecision | null = null;
/** Passphrase supplied with adopt consent (never logged). */
let adoptPassphrase: string | null = null;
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

/** Called when sign-in detects an encrypted guest vault that needs consent. */
export function beginEncryptedGuestAdoptionPrompt(input: {
  guestUserId: string;
  clerkUserId: string;
}): void {
  if (
    pending?.guestUserId === input.guestUserId &&
    pending?.clerkUserId === input.clerkUserId &&
    decision == null
  ) {
    return;
  }
  pending = {
    guestUserId: input.guestUserId,
    clerkUserId: input.clerkUserId,
  };
  decision = null;
  adoptPassphrase = null;
  emit();
}

export function resolveEncryptedGuestAdoptionConsent(input: {
  decision: EncryptedGuestAdoptionDecision;
  passphrase?: string;
}): void {
  if (!pending) {
    throw new Error("encrypted_guest_adoption_not_pending");
  }
  if (input.decision === "adopt_encrypted") {
    if (!input.passphrase) {
      throw new Error("encrypted_guest_adoption_requires_passphrase");
    }
    adoptPassphrase = input.passphrase;
  } else {
    adoptPassphrase = null;
  }
  decision = input.decision;
  emit();
}

/** Clear gate after successful switch or abort that leaves guest scope. */
export function clearEncryptedGuestAdoptionGate(): void {
  pending = null;
  decision = null;
  adoptPassphrase = null;
  emit();
}

/** Test helper */
export function resetEncryptedGuestAdoptionGateForTests(): void {
  clearEncryptedGuestAdoptionGate();
}
