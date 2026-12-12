import type {
  ByokCredentials,
  ByokProviderKind,
} from "@/types/inference-credentials";

type ByokSession = ByokCredentials & {
  userId: string;
};

let session: ByokSession | null = null;

/** Prime in-memory BYOK credentials for the active account (never logged). */
export function primeByokCredentialSession(input: {
  userId: string;
  apiKey: string;
  providerKind: ByokProviderKind;
  providerId: string;
  modelId: string;
  baseUrl?: string;
}): void {
  session = {
    userId: input.userId,
    apiKey: input.apiKey,
    providerKind: input.providerKind,
    providerId: input.providerId,
    modelId: input.modelId,
    baseUrl: input.baseUrl,
  };
}

export function peekByokCredentialSession(
  userId?: string | null,
): ByokCredentials | null {
  if (!session) return null;
  if (userId && session.userId !== userId) return null;
  return {
    providerKind: session.providerKind,
    providerId: session.providerId,
    modelId: session.modelId,
    baseUrl: session.baseUrl,
    apiKey: session.apiKey,
  };
}

/** Clear in-memory BYOK material (account teardown / sign-out). */
export function clearByokCredentialSession(): void {
  if (session) {
    // Best-effort wipe of the string reference.
    session = null;
  }
}

export function clearByokCredentialSessionForAccountTeardown(): void {
  clearByokCredentialSession();
}
