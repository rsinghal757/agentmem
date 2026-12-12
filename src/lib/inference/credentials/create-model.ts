import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import type {
  ByokCredentials,
  ByokProviderKind,
} from "@/types/inference-credentials";
import { CHUTES_API_BASE } from "@/lib/inference/chutes-models";
import { validatePublicHttpsUrl } from "./validate-base-url";

export class InvalidByokBaseUrlError extends Error {
  readonly code = "INVALID_BYOK_BASE_URL";

  constructor(message: string) {
    super(message);
    this.name = "InvalidByokBaseUrlError";
  }
}

export function resolveByokProviderId(input: {
  providerKind: ByokProviderKind;
  providerId?: string;
}): string {
  if (input.providerId && input.providerId.length > 0) {
    return input.providerId;
  }
  return input.providerKind;
}

/** Resolve and SSRF-validate an optional BYOK base URL (defaults allowed as-is). */
export function resolveValidatedByokBaseUrl(
  raw: string | null | undefined,
  fallback?: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return fallback;
  }
  const validated = validatePublicHttpsUrl(trimmed);
  if (!validated.ok) {
    throw new InvalidByokBaseUrlError(validated.error);
  }
  // Prefer the caller’s trimmed form (path-preserving) once host/scheme pass.
  return trimmed.replace(/\/$/, "") === validated.href.replace(/\/$/, "")
    ? trimmed
    : trimmed;
}

/** Build an AI SDK language model from user-supplied BYOK credentials. */
export function createLanguageModelFromByok(
  credentials: ByokCredentials,
): LanguageModel {
  const apiKey = credentials.apiKey.trim();
  if (!apiKey) {
    throw new Error("BYOK API key is required");
  }
  const modelId = credentials.modelId.trim();
  if (!modelId) {
    throw new Error("BYOK model id is required");
  }

  switch (credentials.providerKind) {
    case "openrouter": {
      const client = createOpenRouter({ apiKey });
      return client(modelId);
    }
    case "chutes": {
      const baseURL = resolveValidatedByokBaseUrl(
        credentials.baseUrl,
        CHUTES_API_BASE,
      );
      const client = createOpenAI({
        baseURL,
        apiKey,
        name: "chutes-byok",
      });
      return client.chat(modelId);
    }
    case "openai": {
      const baseURL = resolveValidatedByokBaseUrl(credentials.baseUrl);
      const client = createOpenAI({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
        name: "openai-byok",
      });
      return client.chat(modelId);
    }
    case "anthropic": {
      const baseURL = resolveValidatedByokBaseUrl(credentials.baseUrl);
      const client = createAnthropic({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return client(modelId);
    }
    case "openai-compatible": {
      const baseURL = resolveValidatedByokBaseUrl(credentials.baseUrl);
      if (!baseURL) {
        throw new Error("openai-compatible BYOK requires a base URL");
      }
      const client = createOpenAI({
        baseURL,
        apiKey,
        name: "openai-compatible-byok",
      });
      return client.chat(modelId);
    }
    default: {
      const _exhaustive: never = credentials.providerKind;
      throw new Error(`Unsupported BYOK provider kind: ${_exhaustive}`);
    }
  }
}

const BYOK_PROBE_TIMEOUT_MS = 15_000;

function probeSignal(): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(BYOK_PROBE_TIMEOUT_MS);
  }
  return undefined;
}

/** Lightweight format + reachability probe for settings validation. */
export async function probeByokCredentials(
  credentials: ByokCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!credentials.apiKey.trim()) {
    return { ok: false, error: "API key is empty." };
  }
  if (!credentials.modelId.trim()) {
    return { ok: false, error: "Model id is required." };
  }

  const signal = probeSignal();

  try {
    switch (credentials.providerKind) {
      case "openrouter": {
        const res = await fetchImpl("https://openrouter.ai/api/v1/models", {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "OpenRouter rejected this API key." };
        }
        if (!res.ok) {
          return {
            ok: false,
            error: `OpenRouter probe failed (${res.status}).`,
          };
        }
        return { ok: true };
      }
      case "chutes": {
        let base: string;
        try {
          base = (
            resolveValidatedByokBaseUrl(credentials.baseUrl, CHUTES_API_BASE) ??
            CHUTES_API_BASE
          ).replace(/\/$/, "");
        } catch (error) {
          return {
            ok: false,
            error:
              error instanceof InvalidByokBaseUrlError
                ? error.message
                : "Invalid base URL.",
          };
        }
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "Chutes rejected this API key." };
        }
        // Some Chutes catalogues are public; treat 2xx as success.
        if (!res.ok && res.status !== 404) {
          return { ok: false, error: `Chutes probe failed (${res.status}).` };
        }
        return { ok: true };
      }
      case "openai": {
        let base: string;
        try {
          base = (
            resolveValidatedByokBaseUrl(
              credentials.baseUrl,
              "https://api.openai.com/v1",
            ) ?? "https://api.openai.com/v1"
          ).replace(/\/$/, "");
        } catch (error) {
          return {
            ok: false,
            error:
              error instanceof InvalidByokBaseUrlError
                ? error.message
                : "Invalid base URL.",
          };
        }
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "OpenAI rejected this API key." };
        }
        if (!res.ok) {
          return { ok: false, error: `OpenAI probe failed (${res.status}).` };
        }
        return { ok: true };
      }
      case "anthropic": {
        let base: string;
        try {
          base = (
            resolveValidatedByokBaseUrl(
              credentials.baseUrl,
              "https://api.anthropic.com",
            ) ?? "https://api.anthropic.com"
          ).replace(/\/$/, "");
        } catch (error) {
          return {
            ok: false,
            error:
              error instanceof InvalidByokBaseUrlError
                ? error.message
                : "Invalid base URL.",
          };
        }
        const res = await fetchImpl(`${base}/v1/models`, {
          headers: {
            "x-api-key": credentials.apiKey.trim(),
            "anthropic-version": "2023-06-01",
          },
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "Anthropic rejected this API key." };
        }
        if (!res.ok) {
          return {
            ok: false,
            error: `Anthropic probe failed (${res.status}).`,
          };
        }
        return { ok: true };
      }
      case "openai-compatible": {
        let base: string;
        try {
          const validated = resolveValidatedByokBaseUrl(credentials.baseUrl);
          if (!validated) {
            return { ok: false, error: "Base URL is required." };
          }
          base = validated.replace(/\/$/, "");
        } catch (error) {
          return {
            ok: false,
            error:
              error instanceof InvalidByokBaseUrlError
                ? error.message
                : "Invalid base URL.",
          };
        }
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "Provider rejected this API key." };
        }
        // Many local servers omit auth; accept 2xx or empty catalogue.
        if (!res.ok && res.status !== 404) {
          return {
            ok: false,
            error: `Compatible endpoint probe failed (${res.status}).`,
          };
        }
        return { ok: true };
      }
      default:
        return { ok: false, error: "Unsupported provider kind." };
    }
  } catch {
    return {
      ok: false,
      error: "Could not reach the provider to validate this key.",
    };
  }
}
