import { describe, expect, test } from "bun:test";
import {
  cosineSimilarity,
  hashVectorEmbedding,
  localDenseEmbedding,
  localTextEmbedding,
  resolveEmbeddingBackend,
} from "./embeddings";

describe("local embeddings", () => {
  test("identical corpora produce high cosine similarity (legacy hash alias)", () => {
    const a = localTextEmbedding("machine learning neural networks");
    const b = localTextEmbedding("machine learning neural networks");
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);
  });

  test("unrelated corpora produce lower similarity than related text (hash-vector)", () => {
    const query = hashVectorEmbedding("graph database traversal");
    const related = hashVectorEmbedding("graph traversal nodes edges");
    const unrelated = hashVectorEmbedding("banana bread baking recipe");
    expect(cosineSimilarity(query, related)).toBeGreaterThan(
      cosineSimilarity(query, unrelated),
    );
  });

  test("local-dense aligns synonym paraphrases without shared tokens", () => {
    const query = localDenseEmbedding("automobile acquisition");
    const related = localDenseEmbedding("car vehicle purchase buy");
    const unrelated = localDenseEmbedding("banana bread baking recipe");
    expect(cosineSimilarity(query, related)).toBeGreaterThan(
      cosineSimilarity(query, unrelated),
    );
  });

  test("resolveEmbeddingBackend never marks hash-vector as neural/semantic", () => {
    const hash = resolveEmbeddingBackend("hash-vector");
    expect(hash.isSemantic).toBe(false);
    expect(hash.isNeuralEmbedding).toBe(false);

    const dense = resolveEmbeddingBackend("local-dense");
    expect(dense.isSemantic).toBe(true);
    expect(dense.isNeuralEmbedding).toBe(false);
    expect(dense.requiresNetwork).toBe(false);
  });
});
