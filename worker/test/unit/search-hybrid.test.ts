import { describe, it, expect, vi } from "vitest";
import { searchHybrid } from "../../src/services/search.js";
import type { SearchParams } from "../../src/types/search.js";

/** Mock Ai that returns a deterministic 768-dim vector. */
function mockAi() {
  const run = vi.fn(async (_model: string, opts: { text: string[] }) => ({
    data: opts.text.map(() => new Array(768).fill(0.1)),
  }));
  return { run } as unknown as Ai;
}

/** Mock VectorizeIndex with configurable matches. */
function mockVectorize(matches: Array<{ id: string; score: number }> = []) {
  const query = vi.fn().mockResolvedValue({ matches });
  return { query } as unknown as VectorizeIndex;
}

/**
 * Mock D1 that handles both BM25 FTS queries and enrichFromD1 queries.
 * bm25Rows: returned for FTS queries (must have chunk_id and score fields)
 * enrichRows: returned for enrichFromD1 queries (full chunk+session rows)
 */
function mockDb(
  bm25Rows: Record<string, unknown>[] = [],
  enrichRows: Record<string, unknown>[] = [],
) {
  const prepareFn = vi.fn().mockImplementation((sql: string) => {
    const isFts = sql.includes("chunks_fts");
    const rows = isFts ? bm25Rows : enrichRows;
    return {
      bind: vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: rows }),
      }),
    };
  });
  return { prepare: prepareFn } as unknown as D1Database;
}

function makeEnrichRow(id: string, idx: number) {
  return {
    chunk_id: id,
    session_id: "sess-1",
    turn_index: idx,
    text: `Chunk text for ${id}`,
    owner: "testowner",
    project: "testproject",
    timestamp: "2026-03-26T10:00:00Z",
    primary_model: "claude-sonnet-4-20250514",
    git_branch: "main",
    r2_key_prefix: "testproject/20260326T100000Z_sess-1/",
    timestamp_start: "2026-03-26T10:00:00Z",
  };
}

const baseParams: SearchParams = {
  query: "test query",
  mode: "hybrid",
  limit: 5,
};

describe("searchHybrid", () => {
  it("boosts chunks appearing in both BM25 and semantic results", async () => {
    const ai = mockAi();
    // "common" appears in both, "bm25-only" and "sem-only" in one each
    const vectorize = mockVectorize([
      { id: "common", score: 0.9 },
      { id: "sem-only", score: 0.8 },
    ]);
    const bm25Rows = [
      { chunk_id: "common", score: -1.5 },
      { chunk_id: "bm25-only", score: -1.0 },
    ];
    const enrichRows = [
      makeEnrichRow("common", 0),
      makeEnrichRow("bm25-only", 1),
      makeEnrichRow("sem-only", 2),
    ];
    const db = mockDb(bm25Rows, enrichRows);

    const results = await searchHybrid(ai, vectorize, db, baseParams);
    // "common" should be ranked first since it appears in both arms
    expect(results[0].chunk_id).toBe("common");
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });

  it("over-fetches at 2x the requested limit", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb([], []);

    await searchHybrid(ai, vectorize, db, { ...baseParams, limit: 5 });

    // Vectorize should be called with topK = 10 (2x5)
    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    expect(queryMock.mock.calls[0][1].topK).toBe(10);

    // BM25 FTS query should have LIMIT 10
    const prepareMock = (db as unknown as { prepare: ReturnType<typeof vi.fn> }).prepare;
    const ftsCalls = prepareMock.mock.calls.filter(
      (c: string[]) => c[0].includes("chunks_fts"),
    );
    expect(ftsCalls.length).toBeGreaterThan(0);
    // The SQL should contain the limit binding
    const ftsSql = ftsCalls[0][0] as string;
    expect(ftsSql).toContain("LIMIT");
  });

  it("returns at most params.limit results", async () => {
    const ai = mockAi();
    // 4 semantic results
    const vectorize = mockVectorize([
      { id: "s1", score: 0.9 },
      { id: "s2", score: 0.8 },
      { id: "s3", score: 0.7 },
      { id: "s4", score: 0.6 },
    ]);
    // 4 BM25 results (overlapping with 2)
    const bm25Rows = [
      { chunk_id: "s1", score: -2.0 },
      { chunk_id: "b1", score: -1.5 },
      { chunk_id: "s2", score: -1.0 },
      { chunk_id: "b2", score: -0.5 },
    ];
    const enrichRows = [
      makeEnrichRow("s1", 0),
      makeEnrichRow("s2", 1),
      makeEnrichRow("s3", 2),
      makeEnrichRow("s4", 3),
      makeEnrichRow("b1", 4),
      makeEnrichRow("b2", 5),
    ];
    const db = mockDb(bm25Rows, enrichRows);

    const results = await searchHybrid(ai, vectorize, db, { ...baseParams, limit: 3 });
    expect(results.length).toBeLessThanOrEqual(3);
  });

  it("returns results when only BM25 arm has results", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]); // empty semantic
    const bm25Rows = [{ chunk_id: "bm25-1", score: -1.5 }];
    const enrichRows = [makeEnrichRow("bm25-1", 0)];
    const db = mockDb(bm25Rows, enrichRows);

    const results = await searchHybrid(ai, vectorize, db, baseParams);
    expect(results.length).toBe(1);
    expect(results[0].chunk_id).toBe("bm25-1");
  });

  it("returns results when only semantic arm has results", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([{ id: "sem-1", score: 0.9 }]);
    const bm25Rows: Record<string, unknown>[] = []; // empty BM25
    const enrichRows = [makeEnrichRow("sem-1", 0)];
    const db = mockDb(bm25Rows, enrichRows);

    const results = await searchHybrid(ai, vectorize, db, baseParams);
    expect(results.length).toBe(1);
    expect(results[0].chunk_id).toBe("sem-1");
  });

  it("returns empty array when both arms are empty", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb([], []);

    const results = await searchHybrid(ai, vectorize, db, baseParams);
    expect(results).toHaveLength(0);
  });

  it("passes owner and project filters to Vectorize", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb([], []);

    await searchHybrid(ai, vectorize, db, {
      ...baseParams,
      owner: "myowner",
      project: "myproject",
    });

    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    expect(queryMock.mock.calls[0][1].filter).toEqual({
      owner: "myowner",
      project: "myproject",
    });
  });

  it("results have fused RRF scores (not raw BM25 or similarity)", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([{ id: "chunk-a", score: 0.95 }]);
    const bm25Rows = [{ chunk_id: "chunk-a", score: -1.5 }];
    const enrichRows = [makeEnrichRow("chunk-a", 0)];
    const db = mockDb(bm25Rows, enrichRows);

    const results = await searchHybrid(ai, vectorize, db, baseParams);
    expect(results).toHaveLength(1);
    // RRF score for rank 1 in both lists: 1/(60+1) + 1/(60+1) ≈ 0.0328
    const expectedScore = 2 / 61;
    expect(results[0].score).toBeCloseTo(expectedScore, 4);
  });
});
