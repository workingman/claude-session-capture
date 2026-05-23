import { describe, it, expect, vi } from "vitest";
import { searchSemantic } from "../../src/services/search.js";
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

/** Mock D1 that returns rows for enrichFromD1. */
function mockDb(rows: Record<string, unknown>[] = []) {
  const allFn = vi.fn().mockResolvedValue({ results: rows });
  const bindFn = vi.fn().mockReturnValue({ all: allFn });
  const prepareFn = vi.fn().mockReturnValue({ bind: bindFn });
  return { prepare: prepareFn } as unknown as D1Database;
}

function makeChunkRow(id: string, idx: number) {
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
  mode: "semantic",
  limit: 10,
};

describe("searchSemantic", () => {
  it("returns results ranked by similarity score descending", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([
      { id: "chunk-a", score: 0.95 },
      { id: "chunk-b", score: 0.80 },
    ]);
    const db = mockDb([makeChunkRow("chunk-a", 0), makeChunkRow("chunk-b", 1)]);

    const results = await searchSemantic(ai, vectorize, db, baseParams);
    expect(results).toHaveLength(2);
    expect(results[0].chunk_id).toBe("chunk-a");
    expect(results[0].score).toBe(0.95);
    expect(results[1].chunk_id).toBe("chunk-b");
    expect(results[1].score).toBe(0.80);
  });

  it("returns empty array when Vectorize returns no matches", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    const results = await searchSemantic(ai, vectorize, db, baseParams);
    expect(results).toHaveLength(0);
  });

  it("passes owner filter to Vectorize when provided", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    await searchSemantic(ai, vectorize, db, {
      ...baseParams,
      owner: "myowner",
    });

    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    const callArgs = queryMock.mock.calls[0];
    expect(callArgs[1].filter).toEqual({ owner: "myowner" });
  });

  it("passes project filter to Vectorize when provided", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    await searchSemantic(ai, vectorize, db, {
      ...baseParams,
      project: "myproject",
    });

    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    const callArgs = queryMock.mock.calls[0];
    expect(callArgs[1].filter).toEqual({ project: "myproject" });
  });

  it("passes both owner and project filters when both provided", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    await searchSemantic(ai, vectorize, db, {
      ...baseParams,
      owner: "myowner",
      project: "myproject",
    });

    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    const callArgs = queryMock.mock.calls[0];
    expect(callArgs[1].filter).toEqual({ owner: "myowner", project: "myproject" });
  });

  it("does not pass filter when neither owner nor project provided", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    await searchSemantic(ai, vectorize, db, baseParams);

    const queryMock = vectorize.query as ReturnType<typeof vi.fn>;
    const callArgs = queryMock.mock.calls[0];
    expect(callArgs[1].filter).toBeUndefined();
  });

  it("enriches results with all SearchResult fields from D1", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([{ id: "chunk-x", score: 0.9 }]);
    const db = mockDb([makeChunkRow("chunk-x", 3)]);

    const results = await searchSemantic(ai, vectorize, db, baseParams);
    expect(results).toHaveLength(1);
    const r = results[0];
    expect(r.session_id).toBe("sess-1");
    expect(r.chunk_id).toBe("chunk-x");
    expect(r.turn_index).toBe(3);
    expect(r.snippet).toBe("Chunk text for chunk-x");
    expect(r.owner).toBe("testowner");
    expect(r.primary_model).toBe("claude-sonnet-4-20250514");
  });

  it("calls embedQuery with the search query", async () => {
    const ai = mockAi();
    const vectorize = mockVectorize([]);
    const db = mockDb();

    await searchSemantic(ai, vectorize, db, { ...baseParams, query: "find bugs" });

    const runMock = (ai as unknown as { run: ReturnType<typeof vi.fn> }).run;
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(runMock.mock.calls[0][1].text).toEqual(["find bugs"]);
  });
});
