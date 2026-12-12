import { getConceptLexicon } from "./concept-lexicon";
import { tokenizeForSearch } from "./tokenize";

/** Legacy feature-hashing bag-of-words dimensions (NOT a neural embedding). */
export const HASH_VECTOR_DIMENSIONS = 64;

/** Offline local-dense concept + residual dimensions. */
export const LOCAL_DENSE_DIMENSIONS = 128;

/** @deprecated Use HASH_VECTOR_DIMENSIONS — kept for older imports. */
export const LOCAL_EMBEDDING_DIMENSIONS = HASH_VECTOR_DIMENSIONS;

export type EmbeddingBackendId =
  | "hash-vector"
  | "local-dense"
  | "remote-openai-compatible";

export interface EmbeddingBackendMeta {
  backend: EmbeddingBackendId;
  model: string;
  dimensions: number;
  /** True only for backends that encode conceptual relatedness (not bag-of-hash). */
  isSemantic: boolean;
  /** True only for neural / transformer-style embeddings. */
  isNeuralEmbedding: boolean;
  requiresNetwork: boolean;
  privacy: "local-only" | "remote-with-consent";
}

export interface EmbeddingProvider {
  readonly meta: EmbeddingBackendMeta;
  embed(text: string): Promise<number[]> | number[];
}

const BACKEND_META: Record<EmbeddingBackendId, EmbeddingBackendMeta> = {
  "hash-vector": {
    backend: "hash-vector",
    model: "fnv1a-feature-hash-bow",
    dimensions: HASH_VECTOR_DIMENSIONS,
    isSemantic: false,
    isNeuralEmbedding: false,
    requiresNetwork: false,
    privacy: "local-only",
  },
  "local-dense": {
    backend: "local-dense",
    model: "concept-lexicon-dense-v1",
    dimensions: LOCAL_DENSE_DIMENSIONS,
    isSemantic: true,
    isNeuralEmbedding: false,
    requiresNetwork: false,
    privacy: "local-only",
  },
  "remote-openai-compatible": {
    backend: "remote-openai-compatible",
    model: "openai-compatible",
    dimensions: 0,
    isSemantic: true,
    isNeuralEmbedding: true,
    requiresNetwork: true,
    privacy: "remote-with-consent",
  },
};

/** Default offline semantic backend (never silently remote). */
export const DEFAULT_EMBEDDING_BACKEND: EmbeddingBackendId = "local-dense";

export function resolveEmbeddingBackend(
  backend: EmbeddingBackendId = DEFAULT_EMBEDDING_BACKEND,
): EmbeddingBackendMeta {
  return BACKEND_META[backend];
}

/** FNV-1a hash for deterministic local feature hashing. */
export function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Legacy privacy-preserving feature-hash bag-of-words vector.
 * This is NOT a neural or semantic embedding — do not advertise it as one.
 */
export function hashVectorEmbedding(
  text: string,
  dimensions = HASH_VECTOR_DIMENSIONS,
): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  const tokens = tokenizeForSearch(text);
  for (const token of tokens) {
    const hash = hashToken(token);
    const index = hash % dimensions;
    const sign = (hash >> 8) & 1 ? 1 : -1;
    vec[index] += sign;
  }
  return normalizeEmbedding(vec);
}

/**
 * @deprecated Alias for {@link hashVectorEmbedding}. Prefer naming the backend
 * explicitly so callers do not confuse token hashing with neural embeddings.
 */
export function localTextEmbedding(
  text: string,
  dimensions = HASH_VECTOR_DIMENSIONS,
): number[] {
  return hashVectorEmbedding(text, dimensions);
}

/**
 * Offline local-dense semantic embedding.
 * Shared concept dimensions align synonyms/paraphrases; residual hashed
 * character n-grams cover out-of-lexicon tokens. Fully deterministic / local.
 */
export function localDenseEmbedding(
  text: string,
  dimensions = LOCAL_DENSE_DIMENSIONS,
): number[] {
  const lexicon = getConceptLexicon();
  const conceptDims = Math.min(lexicon.conceptCount, Math.max(8, Math.floor(dimensions / 2)));
  const residualDims = Math.max(1, dimensions - conceptDims);
  const vec = new Array<number>(dimensions).fill(0);

  const tokens = tokenizeForSearch(text);
  for (const token of tokens) {
    const conceptId = lexicon.tokenToConcept.get(token);
    if (conceptId !== undefined && conceptId < conceptDims) {
      vec[conceptId] += 1.5;
    }

    // Character trigram residual — keeps some signal for OOV tokens without
    // pretending unrelated tokens share a concept.
    const padded = `^${token}$`;
    for (let i = 0; i < padded.length - 2; i += 1) {
      const gram = padded.slice(i, i + 3);
      const hash = hashToken(gram);
      const index = conceptDims + (hash % residualDims);
      const sign = (hash >> 8) & 1 ? 1 : -1;
      vec[index] += 0.35 * sign;
    }
  }

  return normalizeEmbedding(vec);
}

/** Sync embed dispatcher for local backends (never remote). */
export function embedTextLocal(
  text: string,
  backend: EmbeddingBackendId = DEFAULT_EMBEDDING_BACKEND,
): number[] {
  if (backend === "hash-vector") {
    return hashVectorEmbedding(text);
  }
  // remote is never silently used on the sync local path
  return localDenseEmbedding(text);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function normalizeEmbedding(vec: number[]): number[] {
  let sumSq = 0;
  for (const value of vec) {
    sumSq += value * value;
  }
  if (sumSq === 0) return vec;
  const scale = 1 / Math.sqrt(sumSq);
  return vec.map((value) => value * scale);
}

export function parseEmbeddingJson(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const numbers = parsed.filter((value): value is number => typeof value === "number");
    if (numbers.length !== parsed.length || numbers.length === 0) return undefined;
    return numbers;
  } catch {
    return undefined;
  }
}

export function serializeEmbedding(vec: number[] | undefined): string | null {
  if (!vec || vec.length === 0) return null;
  return JSON.stringify(vec);
}
