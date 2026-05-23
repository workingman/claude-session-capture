/**
 * Reciprocal Rank Fusion — combines ranked result lists from different
 * search signals into a single fused ranking.
 *
 * Formula: score(d) = Σ 1/(k + rank(d)) across all rankings
 * Default k=60 per the original RRF paper.
 */

export interface RankedItem {
  chunk_id: string;
  rank: number;
}

export function fuseResults(
  ...rankings: RankedItem[][]
): Map<string, number> {
  const k = 60;
  const scores = new Map<string, number>();

  for (const ranking of rankings) {
    for (const { chunk_id, rank } of ranking) {
      scores.set(chunk_id, (scores.get(chunk_id) ?? 0) + 1 / (k + rank));
    }
  }

  return scores;
}

/** Sort a score map into descending-score array of [chunk_id, score] pairs. */
export function sortedFusion(
  ...rankings: RankedItem[][]
): Array<{ chunk_id: string; score: number }> {
  const scores = fuseResults(...rankings);
  return [...scores.entries()]
    .map(([chunk_id, score]) => ({ chunk_id, score }))
    .sort((a, b) => b.score - a.score);
}
