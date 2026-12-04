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
    if (data.error !== "CONSENT_REQUIRED") {
      return null;
    }
    return {
      message:
        data.message ??
        "Confirm in inference settings before the agent can send note context to a remote provider.",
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
  if (payload.allowed || payload.error !== "CONSENT_REQUIRED") {
    return null;
  }
  return {
    message:
      payload.message ??
      "Confirm in inference settings before the agent can send note context to a remote provider.",
    settingsUrl: payload.settingsUrl ?? "/settings/inference",
  };
}