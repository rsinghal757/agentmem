/** Default RRF constant (Cormack et al.). */
export const RRF_K = 60;

/**
 * Reciprocal Rank Fusion over ranked id lists.
 * Returns ids sorted by fused score descending.
 */
export function reciprocalRankFusion(
  rankedLists: string[][],
  k: number = RRF_K,
): string[] {
  const scores = new Map<string, number>();

  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank += 1) {
      const id = list[rank]!;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    }
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

/** Map of id → fused RRF score. */
export function reciprocalRankFusionScores(
  rankedLists: string[][],
  k: number = RRF_K,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank += 1) {
      const id = list[rank]!;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    }
  }
  return scores;
}
