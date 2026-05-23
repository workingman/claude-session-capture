import { describe, it, expect, vi } from "vitest";
import { upsertChunkVectors, ChunkVector } from "../../src/services/vector-indexer.js";

function makeVector(id: string, turnIndex = 0): ChunkVector {
  return {
    id,
    values: new Array(768).fill(0.1),
    metadata: {
      session_id: "sess-1",
      owner: "testowner",
      project: "testproj",
      turn_index: turnIndex,
    },
  };
}

function mockVectorize() {
  return {
    upsert: vi.fn().mockResolvedValue({ count: 0 }),
  } as unknown as VectorizeIndex;
}

describe("Vector indexer", () => {
  it("upserts a small batch of vectors", async () => {
    const vectorize = mockVectorize();
    const vectors = [makeVector("c1"), makeVector("c2")];
    await upsertChunkVectors(vectorize, vectors);
    expect(vectorize.upsert).toHaveBeenCalledTimes(1);
    expect((vectorize.upsert as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(2);
  });

  it("handles empty input as no-op", async () => {
    const vectorize = mockVectorize();
    await upsertChunkVectors(vectorize, []);
    expect(vectorize.upsert).not.toHaveBeenCalled();
  });

  it("batches vectors exceeding 1000 into multiple calls", async () => {
    const vectorize = mockVectorize();
    const vectors = Array.from({ length: 2500 }, (_, i) => makeVector(`c${i}`, i));
    await upsertChunkVectors(vectorize, vectors);
    // 2500 = 1000 + 1000 + 500
    expect(vectorize.upsert).toHaveBeenCalledTimes(3);
    const calls = (vectorize.upsert as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toHaveLength(1000);
    expect(calls[1][0]).toHaveLength(1000);
    expect(calls[2][0]).toHaveLength(500);
  });

  it("handles exactly 1000 vectors in a single call", async () => {
    const vectorize = mockVectorize();
    const vectors = Array.from({ length: 1000 }, (_, i) => makeVector(`c${i}`));
    await upsertChunkVectors(vectorize, vectors);
    expect(vectorize.upsert).toHaveBeenCalledTimes(1);
  });

  it("is idempotent for same vector IDs", async () => {
    const vectorize = mockVectorize();
    const vectors = [makeVector("c1")];
    await upsertChunkVectors(vectorize, vectors);
    await upsertChunkVectors(vectorize, vectors);
    expect(vectorize.upsert).toHaveBeenCalledTimes(2);
    // No errors thrown — idempotent
  });

  it("passes correct metadata structure", async () => {
    const vectorize = mockVectorize();
    const vec = makeVector("sess1:1:0", 3);
    vec.metadata.session_id = "sess-abc";
    vec.metadata.owner = "geoff";
    vec.metadata.project = "my-project";
    await upsertChunkVectors(vectorize, [vec]);
    const upserted = (vectorize.upsert as ReturnType<typeof vi.fn>).mock.calls[0][0][0];
    expect(upserted.id).toBe("sess1:1:0");
    expect(upserted.metadata).toEqual({
      session_id: "sess-abc",
      owner: "geoff",
      project: "my-project",
      turn_index: 3,
    });
  });
});
