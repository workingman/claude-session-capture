import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock chunker to return configurable number of chunks
const mockChunkTranscript = vi.fn();
vi.mock("../../src/services/chunker.js", () => ({
  chunkTranscript: (...args: unknown[]) => mockChunkTranscript(...args),
}));

vi.mock("../../src/services/fts-indexer.js", () => ({
  indexChunksToFts: vi.fn().mockResolvedValue(undefined),
}));

import { handleReindex } from "../../src/handlers/reindex.js";

function makeChunks(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    chunk_id: `sess-1:${i}:0`,
    session_id: "sess-1",
    turn_index: i,
    chunk_index: 0,
    text: `Chunk text content number ${i} with enough length to pass minimum`,
    owner: "testowner",
    project: "testproj",
    timestamp: "2026-03-27T00:00:00Z",
  }));
}

function makeMockDb(sessions: Array<Record<string, string>>) {
  return {
    prepare: vi.fn().mockReturnValue({
      bind: vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: sessions }),
        first: vi.fn().mockResolvedValue(null),
      }),
    }),
    batch: vi.fn().mockResolvedValue([]),
  };
}

function makeMockBucket(transcript: string) {
  return {
    get: vi.fn().mockResolvedValue({ text: () => Promise.resolve(transcript) }),
  };
}

function makeRequest(body?: Record<string, unknown>): Request {
  return new Request("http://localhost/admin/reindex", {
    method: "POST",
    headers: {
      "CF-Access-Client-Id": "test-id",
      "CF-Access-Client-Secret": "test-secret",
    },
    body: body ? JSON.stringify(body) : "",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Reindex batch processing (#42)", () => {
  it("batches queue messages at 50 chunks per message", async () => {
    mockChunkTranscript.mockReturnValue(makeChunks(120));
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "o/p/sess-1/", owner: "testowner", project: "testproj" },
    ];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const env = {
      DB: makeMockDb(sessions),
      TRANSCRIPTS: makeMockBucket("transcript data"),
      EMBED_QUEUE: queue,
    } as any;

    const res = await handleReindex(makeRequest(), env);
    expect(res.status).toBe(200);

    // 120 chunks = 50 + 50 + 20 = 3 messages
    expect(queue.send).toHaveBeenCalledTimes(3);
    expect(queue.send.mock.calls[0][0].chunks).toHaveLength(50);
    expect(queue.send.mock.calls[1][0].chunks).toHaveLength(50);
    expect(queue.send.mock.calls[2][0].chunks).toHaveLength(20);
  });

  it("uses default batchSize of 10 when not specified", async () => {
    const db = makeMockDb([]);
    const env = { DB: db, TRANSCRIPTS: {}, EMBED_QUEUE: {} } as any;

    await handleReindex(makeRequest(), env);

    const bindArgs = db.prepare.mock.results[0].value.bind.mock.calls[0];
    // Last bind parameter is the LIMIT (batchSize)
    expect(bindArgs[bindArgs.length - 1]).toBe(10);
  });

  it("processes multiple sessions with mixed outcomes", async () => {
    // 3 sessions: sess-1 succeeds, sess-2 has no R2 object, sess-3 succeeds
    mockChunkTranscript.mockReturnValue(makeChunks(2));
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "o/p/sess-1/", owner: "o", project: "p" },
      { session_id: "sess-2", r2_key_prefix: "o/p/sess-2/", owner: "o", project: "p" },
      { session_id: "sess-3", r2_key_prefix: "o/p/sess-3/", owner: "o", project: "p" },
    ];
    const bucket = {
      get: vi.fn().mockImplementation((key: string) => {
        if (key.includes("sess-2")) return Promise.resolve(null);
        return Promise.resolve({ text: () => Promise.resolve("data") });
      }),
    };
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const env = { DB: makeMockDb(sessions), TRANSCRIPTS: bucket, EMBED_QUEUE: queue } as any;

    const res = await handleReindex(makeRequest(), env);
    const body = await res.json<{ indexed: number; skipped: number; errors: number }>();
    expect(body.indexed).toBe(2);
    expect(body.errors).toBe(1);
    expect(body.skipped).toBe(0);
  });

  it("works without EMBED_QUEUE binding (FTS-only mode)", async () => {
    mockChunkTranscript.mockReturnValue(makeChunks(2));
    const sessions = [
      { session_id: "sess-1", r2_key_prefix: "o/p/sess-1/", owner: "o", project: "p" },
    ];
    const env = {
      DB: makeMockDb(sessions),
      TRANSCRIPTS: makeMockBucket("data"),
      EMBED_QUEUE: undefined,
    } as any;

    const res = await handleReindex(makeRequest(), env);
    const body = await res.json<{ indexed: number }>();
    expect(body.indexed).toBe(1);
    // No queue error — should succeed with FTS only
  });
});
