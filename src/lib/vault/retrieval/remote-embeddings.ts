import { normalizeEmbedding, type EmbeddingBackendMeta, type EmbeddingProvider } from "./embeddings";

export class RemoteEmbeddingConsentError extends Error {
  readonly code = "REMOTE_EMBEDDING_CONSENT_REQUIRED";

  constructor(message = "Remote embeddings require explicit user consent before note bodies are sent.") {
    super(message);
    this.name = "RemoteEmbeddingConsentError";
  }
}

export interface RemoteEmbeddingProviderOptions {
  endpoint: string;
  apiKey?: string | null;
  /** ISO timestamp when the user granted consent to send note bodies. */
  consentGrantedAt: string | null;
  model?: string;
  fetchImpl?: typeof fetch;
}

/**
 * OpenAI-compatible `/v1/embeddings` provider.
 * Never sends note bodies without explicit consent (fail closed).
 */
export function createRemoteEmbeddingProvider(
  options: RemoteEmbeddingProviderOptions,
): EmbeddingProvider {
  const model = options.model ?? "text-embedding-3-small";
  const meta: EmbeddingBackendMeta = {
    backend: "remote-openai-compatible",
    model,
    dimensions: 0,
    isSemantic: true,
    isNeuralEmbedding: true,
    requiresNetwork: true,
    privacy: "remote-with-consent",
  };

  return {
    meta,
    async embed(text: string): Promise<number[]> {
      if (!options.consentGrantedAt) {
        throw new RemoteEmbeddingConsentError();
      }
      const fetchImpl = options.fetchImpl ?? globalThis.fetch;
      if (!fetchImpl) {
        throw new Error("fetch is unavailable for remote embeddings");
      }

      const response = await fetchImpl(options.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          input: text,
        }),
      });

      if (!response.ok) {
        throw new Error(`Remote embedding request failed (${response.status})`);
      }

      const payload = (await response.json()) as {
        data?: Array<{ embedding?: number[] }>;
      };
      const embedding = payload.data?.[0]?.embedding;
      if (!Array.isArray(embedding) || embedding.length === 0) {
        throw new Error("Remote embedding response missing vector");
      }
      return normalizeEmbedding(embedding);
    },
  };
}
