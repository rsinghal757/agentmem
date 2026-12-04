import { tokenizeForSearch } from "./tokenize";

export const LOCAL_EMBEDDING_DIMENSIONS = 64;

/** FNV-1a hash for deterministic local feature hashing. */
export function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Privacy-preserving local embedding (no network). Suitable for private notes. */
export function localTextEmbedding(text: string, dimensions = LOCAL_EMBEDDING_DIMENSIONS): number[] {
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

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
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