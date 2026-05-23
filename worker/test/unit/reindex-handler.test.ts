import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock services before importing handler
vi.mock("../../src/services/chunker.js", () => ({
  chunkTranscript: vi.fn().mockReturnValue([
    {
      chunk_id: "sess-1:0:0",
      session_id: "sess-1",
      turn_index: 0,
      chunk_index: 0,
      text: "Hello world test chunk with enough text to pass minimum length",
      owner: "testowner",
      project: "testproj",
      timestamp: "2026-03-27T00:00:00Z",
    },
  ]),
}));

vi.mock("../../src/services/fts-indexer.js", () => ({
  indexChunksToFts: vi.fn().mockResolvedValue(undefined),
}));

import { handleReindex } from "../../src/handlers/reindex.js";
import { chunkTranscript } from "../../src/services/chunker.js";
import { indexChunksToFts } from "../../src/services/fts-indexer.js";

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    DB: makeMockDb([]),
    TRANSCRIPTS: makeMockBucket({}),
    EMBED_QUEUE: makeMockQueue(),
    ...overrides,
  } as any;
}

function makeMockQueue() {
  return {
    send: vi.fn().mockResolvedValue(undefined),
    sendBatch: vi.fn().mockResolvedValue(undefined),
  };
}

function makeMockDb(unindexedSessions: Array<Record<string, string>>, hasChunks = false) {
  return {
    prepare: vi.fn().mockReturnValue({
      bind: vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: unindexedSessions }),
        first: vi.fn().mockResolvedValue(hasChunks ? { 1: 1 } : null),
      }),
    }),
    batch: vi.fn().mockResolvedValue([]),
  };
}

function makeMockBucket(objects: Record<string, string>) {
  return {
    get: vi.fn().mockImplementation((key: string) => {
      if (objects[key]) {
        return Promise.resolve({ text: () => Promise.resolve(objects[key]) });
      }
      return Promise.resolve(null);
    }),
  };
}

function makeRequest(body?: Record<string, unknown>): Request {
  const headers: Record<string, string> = {
    "CF-Access-Client-Id": "test-id",
    "CF-Access-Client-Secret": "test-secret",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return new Request("http://localhost/admin/reindex", {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : "",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("handleReindex", () => {
  it("returns 200 with zero counts when no unindexed sessions", async () => {
    const env = makeEnv();
    const res = await handleReindex(makeRequest(), env);
    expect(res.status).toBe(200);
    const body = await res.json<{ status: string; indexed: number; skipped: number; errors: number }>();
    expect(body).toEqual({ status: "ok", indexed: 0, skipped: 0, errors: 0 });
  });

  it("returns 400 for invalid JSON body", async () => {
    const req = new Request("http://localhost/admin/reindex", {
      method: "POST",
      headers: {
        "CF-Access-Client-Id": "test-id",
        "CF-Access-Client-Secret": "test-secret",
      },
      body: "not valid json",
    });
    const env = makeEnv();
    const res = await handleReindex(req, env);
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string }>();
    expect(body.error).toBe("invalid JSON body");
  });

  it("processes an unindexed session: chunks, FTS-indexes, and enqueues", async () => {
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "owner/proj/sess-1/", owner: "testowner", project: "testproj" },
    ];
    const transcript = '{"type":"summary"}\n{"type":"human","message":{"content":[{"type":"text","text":"Hello"}]}}\n';
    const db = makeMockDb(sessions);
    const bucket = makeMockBucket({ "owner/proj/sess-1/raw.jsonl": transcript });
    const queue = makeMockQueue();
    const env = makeEnv({ DB: db, TRANSCRIPTS: bucket, EMBED_QUEUE: queue });

    const res = await handleReindex(makeRequest(), env);
    expect(res.status).toBe(200);
    const body = await res.json<{ indexed: number; skipped: number; errors: number }>();
    expect(body.indexed).toBe(1);
    expect(body.skipped).toBe(0);
    expect(body.errors).toBe(0);

    expect(chunkTranscript).toHaveBeenCalledWith(transcript, "sess-1", "testowner", "testproj");
    expect(indexChunksToFts).toHaveBeenCalled();
    expect(queue.send).toHaveBeenCalled();
  });

  it("counts error when R2 object is missing", async () => {
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "owner/proj/sess-1/", owner: "testowner", project: "testproj" },
    ];
    const db = makeMockDb(sessions);
    const bucket = makeMockBucket({}); // empty — no objects
    const env = makeEnv({ DB: db, TRANSCRIPTS: bucket });

    const res = await handleReindex(makeRequest(), env);
    const body = await res.json<{ indexed: number; errors: number }>();
    expect(body.indexed).toBe(0);
    expect(body.errors).toBe(1);
  });

  it("skips sessions that gained chunks between query and processing", async () => {
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "owner/proj/sess-1/", owner: "testowner", project: "testproj" },
    ];
    const db = makeMockDb(sessions, true); // hasChunks = true
    const env = makeEnv({ DB: db });

    const res = await handleReindex(makeRequest(), env);
    const body = await res.json<{ indexed: number; skipped: number }>();
    expect(body.indexed).toBe(0);
    expect(body.skipped).toBe(1);
  });

  it("applies batchSize parameter to LIMIT query", async () => {
    const db = makeMockDb([]);
    const env = makeEnv({ DB: db });

    await handleReindex(makeRequest({ batchSize: 5 }), env);

    // The prepare().bind() should have been called with 5 as the LIMIT
    const bindCalls = db.prepare.mock.results.map(
      (r: { value: { bind: ReturnType<typeof vi.fn> } }) => r.value.bind.mock.calls,
    );
    // First call is the findUnindexedSessions query
    const firstBind = bindCalls[0]?.[0];
    expect(firstBind).toContain(5);
  });

  it("clamps batchSize to range 1-100", async () => {
    const db = makeMockDb([]);
    const env = makeEnv({ DB: db });

    // batchSize: 0 should become 1
    await handleReindex(makeRequest({ batchSize: 0 }), env);
    let bindCalls = db.prepare.mock.results.map(
      (r: { value: { bind: ReturnType<typeof vi.fn> } }) => r.value.bind.mock.calls,
    );
    expect(bindCalls[0]?.[0]).toContain(1);

    vi.clearAllMocks();

    // batchSize: 999 should become 100
    const db2 = makeMockDb([]);
    const env2 = makeEnv({ DB: db2 });
    await handleReindex(makeRequest({ batchSize: 999 }), env2);
    bindCalls = db2.prepare.mock.results.map(
      (r: { value: { bind: ReturnType<typeof vi.fn> } }) => r.value.bind.mock.calls,
    );
    expect(bindCalls[0]?.[0]).toContain(100);
  });

  it("continues processing remaining sessions when one fails", async () => {
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "owner/proj/sess-1/", owner: "testowner", project: "testproj" },
      { session_id: "sess-2", r2_key_prefix: "owner/proj/sess-2/", owner: "testowner", project: "testproj" },
    ];
    const transcript = '{"type":"summary"}\n';
    // sess-1 missing from R2, sess-2 present
    const bucket = makeMockBucket({ "owner/proj/sess-2/raw.jsonl": transcript });
    const db = makeMockDb(sessions);
    const queue = makeMockQueue();
    const env = makeEnv({ DB: db, TRANSCRIPTS: bucket, EMBED_QUEUE: queue });

    const res = await handleReindex(makeRequest(), env);
    const body = await res.json<{ indexed: number; errors: number }>();
    expect(body.errors).toBe(1);   // sess-1 failed
    expect(body.indexed).toBe(1);  // sess-2 succeeded
  });

  it("passes owner and project filters to D1 query", async () => {
    const db = makeMockDb([]);
    const env = makeEnv({ DB: db });

    await handleReindex(makeRequest({ owner: "geoff", project: "myapp" }), env);

    const prepareCalls = db.prepare.mock.calls;
    const sql = prepareCalls[0]?.[0] as string;
    expect(sql).toContain("s.owner = ?");
    expect(sql).toContain("s.project = ?");

    const bindCalls = db.prepare.mock.results[0].value.bind.mock.calls[0];
    expect(bindCalls).toContain("geoff");
    expect(bindCalls).toContain("myapp");
  });
});
