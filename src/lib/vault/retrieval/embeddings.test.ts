import { describe, expect, test } from "bun:test";
import { cosineSimilarity, localTextEmbedding } from "./embeddings";

describe("local embeddings", () => {
  test("identical corpora produce high cosine similarity", () => {
    const a = localTextEmbedding("machine learning neural networks");
    const b = localTextEmbedding("machine learning neural networks");
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);
  });

  test("unrelated corpora produce lower similarity than related text", () => {
    const query = localTextEmbedding("graph database traversal");
    const related = localTextEmbedding("graph traversal nodes edges");
    const unrelated = localTextEmbedding("banana bread baking recipe");
    expect(cosineSimilarity(query, related)).toBeGreaterThan(
      cosineSimilarity(query, unrelated),
    );
  });
});