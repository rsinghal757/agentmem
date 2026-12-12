export type InferenceGatePayload = {
  message: string;
  settingsUrl: string;
};

export async function inferenceGateFromResponse(
  response: Response,
): Promise<InferenceGatePayload | null> {
  if (response.status !== 403) {
    return null;
  }
  try {
    const data = (await response.clone().json()) as {
      error?: string;
      message?: string;
      settingsUrl?: string;
    };
    if (
      data.error !== "CONSENT_REQUIRED" &&
      data.error !== "BYOK_CREDENTIALS_REQUIRED"
    ) {
      return null;
    }
    return {
      message:
        data.message ??
        (data.error === "BYOK_CREDENTIALS_REQUIRED"
          ? "Add your own API key in inference settings to use bring-your-own-key mode."
          : "Confirm in inference settings before the agent can send note context to a remote provider."),
      settingsUrl: data.settingsUrl ?? "/settings/inference",
    };
  } catch {
    return null;
  }
}

export function inferenceGateFromStatusPayload(payload: {
  allowed?: boolean;
  error?: string;
  message?: string;
  settingsUrl?: string;
}): InferenceGatePayload | null {
  if (
    payload.allowed ||
    (payload.error !== "CONSENT_REQUIRED" &&
      payload.error !== "BYOK_CREDENTIALS_REQUIRED")
  ) {
    return null;
  }
  return {
    message:
      payload.message ??
      (payload.error === "BYOK_CREDENTIALS_REQUIRED"
        ? "Add your own API key in inference settings to use bring-your-own-key mode."
        : "Confirm in inference settings before the agent can send note context to a remote provider."),
    settingsUrl: payload.settingsUrl ?? "/settings/inference",
  };
}