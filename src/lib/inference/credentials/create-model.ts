import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import type {
  ByokCredentials,
  ByokProviderKind,
} from "@/types/inference-credentials";
import { CHUTES_API_BASE } from "@/lib/inference/chutes-models";

export function resolveByokProviderId(input: {
  providerKind: ByokProviderKind;
  providerId?: string;
}): string {
  if (input.providerId && input.providerId.length > 0) {
    return input.providerId;
  }
  return input.providerKind;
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
      const client = createOpenAI({
        baseURL: credentials.baseUrl?.trim() || CHUTES_API_BASE,
        apiKey,
        name: "chutes-byok",
      });
      return client.chat(modelId);
    }
    case "openai": {
      const client = createOpenAI({
        apiKey,
        ...(credentials.baseUrl?.trim()
          ? { baseURL: credentials.baseUrl.trim() }
          : {}),
        name: "openai-byok",
      });
      return client.chat(modelId);
    }
    case "anthropic": {
      const client = createAnthropic({
        apiKey,
        ...(credentials.baseUrl?.trim()
          ? { baseURL: credentials.baseUrl.trim() }
          : {}),
      });
      return client(modelId);
    }
    case "openai-compatible": {
      const baseURL = credentials.baseUrl?.trim();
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

  try {
    switch (credentials.providerKind) {
      case "openrouter": {
        const res = await fetchImpl("https://openrouter.ai/api/v1/models", {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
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
        const base = (credentials.baseUrl?.trim() || CHUTES_API_BASE).replace(
          /\/$/,
          "",
        );
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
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
        const base =
          credentials.baseUrl?.trim().replace(/\/$/, "") ||
          "https://api.openai.com/v1";
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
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
        const base =
          credentials.baseUrl?.trim().replace(/\/$/, "") ||
          "https://api.anthropic.com";
        const res = await fetchImpl(`${base}/v1/models`, {
          headers: {
            "x-api-key": credentials.apiKey.trim(),
            "anthropic-version": "2023-06-01",
          },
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
        const base = credentials.baseUrl?.trim().replace(/\/$/, "");
        if (!base) {
          return { ok: false, error: "Base URL is required." };
        }
        const res = await fetchImpl(`${base}/models`, {
          headers: { Authorization: `Bearer ${credentials.apiKey.trim()}` },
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
