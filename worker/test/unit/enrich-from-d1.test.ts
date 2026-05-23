import { describe, it, expect, vi } from "vitest";
import { enrichFromD1 } from "../../src/services/search.js";

/** Build a mock D1Database that returns the given rows for any query. */
function makeMockDb(rows: Record<string, unknown>[] = []) {
  const allFn = vi.fn().mockResolvedValue({ results: rows });
  const bindFn = vi.fn().mockReturnValue({ all: allFn });
  const prepareFn = vi.fn().mockReturnValue({ bind: bindFn });
  return {
    prepare: prepareFn,
    _bind: bindFn,
    _all: allFn,
  };
}

const sampleRow = {
  chunk_id: "chunk-1",
  session_id: "sess-1",
  turn_index: 0,
  text: "Hello world",
  owner: "testowner",
  project: "testproject",
  timestamp: "2026-03-26T10:00:00Z",
  primary_model: "claude-sonnet-4-20250514",
  git_branch: "main",
  r2_key_prefix: "testproject/20260326T100000Z_sess-1/",
  timestamp_start: "2026-03-26T10:00:00Z",
};

describe("enrichFromD1", () => {
  it("returns empty Map for empty chunkIds without querying D1", async () => {
    const db = makeMockDb();
    const result = await enrichFromD1(db as unknown as D1Database, []);
    expect(result.size).toBe(0);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("returns empty Map for unknown chunk IDs", async () => {
    const db = makeMockDb([]); // no rows returned
    const result = await enrichFromD1(db as unknown as D1Database, ["unknown-id"]);
    expect(result.size).toBe(0);
    expect(db.prepare).toHaveBeenCalledTimes(1);
  });

  it("correctly maps chunk IDs to SearchResult objects", async () => {
    const db = makeMockDb([sampleRow]);
    const result = await enrichFromD1(db as unknown as D1Database, ["chunk-1"]);
    expect(result.size).toBe(1);
    const item = result.get("chunk-1")!;
    expect(item.session_id).toBe("sess-1");
    expect(item.chunk_id).toBe("chunk-1");
    expect(item.turn_index).toBe(0);
    expect(item.score).toBe(0); // default score
    expect(item.snippet).toBe("Hello world");
    expect(item.owner).toBe("testowner");
    expect(item.project).toBe("testproject");
    expect(item.primary_model).toBe("claude-sonnet-4-20250514");
    expect(item.git_branch).toBe("main");
    expect(item.r2_key_prefix).toBe("testproject/20260326T100000Z_sess-1/");
    expect(item.timestamp_start).toBe("2026-03-26T10:00:00Z");
  });

  it("truncates long text to 300 chars + ellipsis", async () => {
    const longText = "a".repeat(400);
    const db = makeMockDb([{ ...sampleRow, text: longText }]);
    const result = await enrichFromD1(db as unknown as D1Database, ["chunk-1"]);
    const item = result.get("chunk-1")!;
    expect(item.snippet.length).toBe(303); // 300 + "..."
    expect(item.snippet.endsWith("...")).toBe(true);
  });

  it("handles null session fields gracefully", async () => {
    const rowNoSession = {
      ...sampleRow,
      primary_model: null,
      git_branch: null,
      r2_key_prefix: null,
      timestamp_start: null,
    };
    const db = makeMockDb([rowNoSession]);
    const result = await enrichFromD1(db as unknown as D1Database, ["chunk-1"]);
    const item = result.get("chunk-1")!;
    expect(item.primary_model).toBeUndefined();
    expect(item.git_branch).toBeNull();
    expect(item.r2_key_prefix).toBeUndefined();
    expect(item.timestamp_start).toBeUndefined();
  });

  it("batches queries for more than 50 chunk IDs", async () => {
    const ids = Array.from({ length: 75 }, (_, i) => `chunk-${i}`);
    const db = makeMockDb([]); // no rows, just testing batching
    await enrichFromD1(db as unknown as D1Database, ids);
    // 75 IDs = 2 batches: 50 + 25
    expect(db.prepare).toHaveBeenCalledTimes(2);
    // First batch should have 50 placeholders
    const sql1 = db.prepare.mock.calls[0][0] as string;
    const placeholders1 = sql1.match(/\?\d+/g) ?? [];
    expect(placeholders1.length).toBe(50);
    // Second batch should have 25 placeholders
    const sql2 = db.prepare.mock.calls[1][0] as string;
    const placeholders2 = sql2.match(/\?\d+/g) ?? [];
    expect(placeholders2.length).toBe(25);
  });

  it("maps multiple chunk IDs correctly", async () => {
    const row2 = { ...sampleRow, chunk_id: "chunk-2", turn_index: 1 };
    const db = makeMockDb([sampleRow, row2]);
    const result = await enrichFromD1(db as unknown as D1Database, ["chunk-1", "chunk-2"]);
    expect(result.size).toBe(2);
    expect(result.get("chunk-1")!.turn_index).toBe(0);
    expect(result.get("chunk-2")!.turn_index).toBe(1);
  });
});
