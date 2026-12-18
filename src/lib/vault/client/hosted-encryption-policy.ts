export type HostedEncryptionPolicyState = {
  atRestEncryptionEnabled: boolean;
};

export type HostedPolicySyncResult =
  | { ok: true; state: HostedEncryptionPolicyState }
  | { ok: false; kind: "network" | "http"; status?: number; message: string };

export function hostedPolicyOutOfSync(
  localEncryptionEnabled: boolean,
  serverFlag: HostedEncryptionPolicyState | null,
): boolean {
  return localEncryptionEnabled && serverFlag?.atRestEncryptionEnabled !== true;
}

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

async function defaultVaultApiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  // Hosted storage auth only (Clerk cookies or gated acceptance — never guest headers).
  const { hostedStorageFetch } = await import("@/lib/acceptance/acceptance-fetch");
  return hostedStorageFetch(input, init);
}

export async function fetchHostedEncryptionPolicy(
  fetchFn: FetchLike = defaultVaultApiFetch,
): Promise<HostedPolicySyncResult> {
  try {
    const response = await fetchFn("/api/vault/encryption");
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      return {
        ok: false,
        kind: "http",
        status: response.status,
        message:
          (data as { error?: string }).error ||
          `Could not load hosted encryption policy (${response.status})`,
      };
    }
    const state = (await response.json()) as HostedEncryptionPolicyState;
    return { ok: true, state };
  } catch {
    return {
      ok: false,
      kind: "network",
      message: "Could not reach the server to load hosted encryption policy.",
    };
  }
}

/** Re-sync server ciphertext flag only (no local key changes). */
export async function syncHostedEncryptionPolicy(
  atRestEncryptionEnabled: boolean,
  fetchFn: FetchLike = defaultVaultApiFetch,
): Promise<HostedPolicySyncResult> {
  try {
    const response = await fetchFn("/api/vault/encryption", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ atRestEncryptionEnabled }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
      atRestEncryptionEnabled?: boolean;
    };
    if (!response.ok) {
      return {
        ok: false,
        kind: "http",
        status: response.status,
        message: data.error || `Hosted policy sync failed (${response.status})`,
      };
    }
    const serverFlag = data.atRestEncryptionEnabled === true;
    if (atRestEncryptionEnabled && !serverFlag) {
      return {
        ok: false,
        kind: "http",
        status: response.status,
        message: data.error || "Hosted encryption policy did not persist as enabled.",
      };
    }
    if (!atRestEncryptionEnabled && serverFlag) {
      return {
        ok: false,
        kind: "http",
        status: response.status,
        message: data.error || "Hosted encryption policy did not persist as disabled.",
      };
    }
    return {
      ok: true,
      state: { atRestEncryptionEnabled: serverFlag },
    };
  } catch {
    return {
      ok: false,
      kind: "network",
      message: "Could not reach the server to sync hosted encryption policy.",
    };
  }
}