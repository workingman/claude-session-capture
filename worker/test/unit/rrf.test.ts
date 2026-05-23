import { describe, it, expect } from "vitest";
import { fuseResults, sortedFusion } from "../../src/services/rrf.js";

describe("Reciprocal Rank Fusion", () => {
  it("assigns higher scores to items ranked highly in both lists", () => {
    const bm25 = [
      { chunk_id: "a", rank: 1 },
      { chunk_id: "b", rank: 2 },
      { chunk_id: "c", rank: 3 },
    ];
    const semantic = [
      { chunk_id: "b", rank: 1 },
      { chunk_id: "a", rank: 2 },
      { chunk_id: "d", rank: 3 },
    ];

    const sorted = sortedFusion(bm25, semantic);
    // Both a and b appear in both lists — should be top two
    const topTwo = sorted.slice(0, 2).map((r) => r.chunk_id);
    expect(topTwo).toContain("a");
    expect(topTwo).toContain("b");
  });

  it("handles single ranking list", () => {
    const ranking = [
      { chunk_id: "x", rank: 1 },
      { chunk_id: "y", rank: 2 },
    ];
    const scores = fuseResults(ranking);
    expect(scores.get("x")!).toBeGreaterThan(scores.get("y")!);
  });

  it("returns empty map for empty input", () => {
    const scores = fuseResults([], []);
    expect(scores.size).toBe(0);
  });

  it("items only in one list still get a score", () => {
    const bm25 = [{ chunk_id: "only-bm25", rank: 1 }];
    const semantic = [{ chunk_id: "only-semantic", rank: 1 }];
    const scores = fuseResults(bm25, semantic);
    expect(scores.has("only-bm25")).toBe(true);
    expect(scores.has("only-semantic")).toBe(true);
    // Same rank in their respective lists = same score
    expect(scores.get("only-bm25")).toBe(scores.get("only-semantic"));
  });

  it("sortedFusion returns results in descending score order", () => {
    const list = [
      { chunk_id: "low", rank: 100 },
      { chunk_id: "high", rank: 1 },
      { chunk_id: "mid", rank: 50 },
    ];
    const sorted = sortedFusion(list);
    expect(sorted[0].chunk_id).toBe("high");
    expect(sorted[sorted.length - 1].chunk_id).toBe("low");
  });
});
