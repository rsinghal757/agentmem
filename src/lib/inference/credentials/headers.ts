import type {
  ByokPassThroughPayload,
  ByokProviderKind,
} from "@/types/inference-credentials";

export const BYOK_HEADER_API_KEY = "x-agentmem-byok-api-key";
export const BYOK_HEADER_PROVIDER_KIND = "x-agentmem-byok-provider-kind";
export const BYOK_HEADER_PROVIDER_ID = "x-agentmem-byok-provider-id";
export const BYOK_HEADER_MODEL_ID = "x-agentmem-byok-model-id";
export const BYOK_HEADER_BASE_URL = "x-agentmem-byok-base-url";
export const BYOK_HEADER_MODE = "x-agentmem-inference-mode";
/** Provider id the user explicitly consented to (client-recorded). */
export const BYOK_HEADER_CONSENT_PROVIDER = "x-agentmem-byok-consent-provider";
/** ISO timestamp of that explicit consent. */
export const BYOK_HEADER_CONSENT_AT = "x-agentmem-byok-consent-at";
/**
 * Guest on-device hosted provider/model selection hint for `/api/chat`.
 * Never authoritative for authenticated users with stored preferences.
 */
export const HOSTED_HINT_HEADER_PROVIDER_ID =
  "x-agentmem-hosted-provider-id";
export const HOSTED_HINT_HEADER_MODEL_ID = "x-agentmem-hosted-model-id";

export type HostedSelectionHint = {
  providerId: string;
  modelId: string;
};

const BYOK_PROVIDER_KINDS = new Set<ByokProviderKind>([
  "openrouter",
  "chutes",
  "openai",
  "anthropic",
  "openai-compatible",
]);

function headerValue(
  headers: Headers | Record<string, string | undefined> | null | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === "function") {
    const value = (headers as Headers).get(name);
    return value?.trim() || undefined;
  }
  const record = headers as Record<string, string | undefined>;
  // Headers are case-insensitive; check common casings.
  const direct =
    record[name] ??
    record[name.toLowerCase()] ??
    Object.entries(record).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    )?.[1];
  return typeof direct === "string" && direct.trim() ? direct.trim() : undefined;
}

export function buildByokPassThroughHeaders(
  credentials: ByokPassThroughPayload,
): Record<string, string> {
  const headers: Record<string, string> = {
    [BYOK_HEADER_MODE]: "byok",
    [BYOK_HEADER_API_KEY]: credentials.apiKey,
    [BYOK_HEADER_PROVIDER_KIND]: credentials.providerKind,
    [BYOK_HEADER_PROVIDER_ID]: credentials.providerId,
    [BYOK_HEADER_MODEL_ID]: credentials.modelId,
  };
  if (credentials.baseUrl) {
    headers[BYOK_HEADER_BASE_URL] = credentials.baseUrl;
  }
  return headers;
}

export function parseByokPassThroughHeaders(
  headers: Headers | Record<string, string | undefined> | null | undefined,
): ByokPassThroughPayload | null {
  const apiKey = headerValue(headers, BYOK_HEADER_API_KEY);
  const providerKindRaw = headerValue(headers, BYOK_HEADER_PROVIDER_KIND);
  const providerId = headerValue(headers, BYOK_HEADER_PROVIDER_ID);
  const modelId = headerValue(headers, BYOK_HEADER_MODEL_ID);
  const baseUrl = headerValue(headers, BYOK_HEADER_BASE_URL);

  if (!apiKey || !providerKindRaw || !providerId || !modelId) {
    return null;
  }
  if (!BYOK_PROVIDER_KINDS.has(providerKindRaw as ByokProviderKind)) {
    return null;
  }

  return {
    apiKey,
    providerKind: providerKindRaw as ByokProviderKind,
    providerId,
    modelId,
    baseUrl,
  };
}

export function parseInferenceModeHeader(
  headers: Headers | Record<string, string | undefined> | null | undefined,
): "hosted" | "byok" | undefined {
  const mode = headerValue(headers, BYOK_HEADER_MODE);
  if (mode === "byok" || mode === "hosted") return mode;
  return undefined;
}

/**
 * Explicit client-recorded provider consent (never inferred server-side).
 * Returns a single-entry consents map when both consent headers are present.
 */
export function parseExplicitProviderConsentHeaders(
  headers: Headers | Record<string, string | undefined> | null | undefined,
): Record<string, string> | null {
  const providerId = headerValue(headers, BYOK_HEADER_CONSENT_PROVIDER);
  const consentedAt = headerValue(headers, BYOK_HEADER_CONSENT_AT);
  if (!providerId || !consentedAt) {
    return null;
  }
  return { [providerId]: consentedAt };
}

export function buildExplicitProviderConsentHeaders(
  providerId: string,
  consentedAt: string,
): Record<string, string> {
  return {
    [BYOK_HEADER_CONSENT_PROVIDER]: providerId,
    [BYOK_HEADER_CONSENT_AT]: consentedAt,
  };
}

export function buildHostedSelectionHintHeaders(
  hint: HostedSelectionHint,
): Record<string, string> {
  return {
    [HOSTED_HINT_HEADER_PROVIDER_ID]: hint.providerId,
    [HOSTED_HINT_HEADER_MODEL_ID]: hint.modelId,
  };
}

export function parseHostedSelectionHintHeaders(
  headers: Headers | Record<string, string | undefined> | null | undefined,
): HostedSelectionHint | null {
  const providerId = headerValue(headers, HOSTED_HINT_HEADER_PROVIDER_ID);
  const modelId = headerValue(headers, HOSTED_HINT_HEADER_MODEL_ID);
  if (!providerId || !modelId) {
    return null;
  }
  return { providerId, modelId };
}

/**
 * Deep-redact known BYOK secret values from arbitrary JSON-ish structures
 * so logs / error payloads never echo user API keys.
 */
export function redactByokSecretsFromValue<T>(value: T, secrets: string[] = []): T {
  const collected = new Set(
    secrets.filter((s) => typeof s === "string" && s.length > 0),
  );

  const visitCollect = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visitCollect(item);
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (
        key.toLowerCase().includes("api-key") ||
        key.toLowerCase().includes("apikey") ||
        key === BYOK_HEADER_API_KEY
      ) {
        if (typeof child === "string" && child.length > 0) {
          collected.add(child);
        }
      }
      visitCollect(child);
    }
  };
  visitCollect(value);

  if (collected.size === 0) {
    return value;
  }

  const redactString = (text: string): string => {
    let out = text;
    for (const secret of collected) {
      if (secret && out.includes(secret)) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
    return out;
  };

  const visitRedact = (node: unknown): unknown => {
    if (typeof node === "string") {
      return redactString(node);
    }
    if (!node || typeof node !== "object") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(visitRedact);
    }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (
        key.toLowerCase().includes("api-key") ||
        key.toLowerCase().includes("apikey") ||
        key === BYOK_HEADER_API_KEY
      ) {
        out[key] = "[REDACTED]";
        continue;
      }
      out[key] = visitRedact(child);
    }
    return out;
  };

  return visitRedact(value) as T;
}
