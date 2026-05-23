import { describe, it, expect, vi } from "vitest";
import { enqueueForEmbedding } from "../../src/handlers/ingest.js";
import type { Chunk } from "../../src/services/chunker.js";
import type { EmbedQueueMessage } from "../../src/types/search.js";

function makeChunk(id: string, turnIndex: number, text = "some chunk text here that is long enough"): Chunk {
  return {
    chunk_id: id,
    session_id: "sess-1",
    turn_index: turnIndex,
    chunk_index: 0,
    text,
    owner: "testowner",
    project: "testproj",
    timestamp: "2026-03-26T10:00:00Z",
  };
}

function mockQueue() {
  return {
    send: vi.fn().mockResolvedValue(undefined),
    sendBatch: vi.fn().mockResolvedValue(undefined),
  } as unknown as Queue<EmbedQueueMessage>;
}

describe("enqueueForEmbedding", () => {
  it("sends a single message for <=50 chunks", async () => {
    const queue = mockQueue();
    const chunks = [makeChunk("c1", 1), makeChunk("c2", 2)];
    await enqueueForEmbedding(queue, "sess-1", chunks);
    expect(queue.send).toHaveBeenCalledTimes(1);
    const msg = (queue.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as EmbedQueueMessage;
    expect(msg.sessionId).toBe("sess-1");
    expect(msg.chunks).toHaveLength(2);
    expect(msg.chunks[0].chunkId).toBe("c1");
    expect(msg.chunks[0].turnIndex).toBe(1);
  });

  it("batches >50 chunks into multiple messages", async () => {
    const queue = mockQueue();
    const chunks = Array.from({ length: 120 }, (_, i) => makeChunk(`c${i}`, i));
    await enqueueForEmbedding(queue, "sess-1", chunks);
    // 120 chunks = 50 + 50 + 20
    expect(queue.send).toHaveBeenCalledTimes(3);
    const calls = (queue.send as ReturnType<typeof vi.fn>).mock.calls;
    expect((calls[0][0] as EmbedQueueMessage).chunks).toHaveLength(50);
    expect((calls[1][0] as EmbedQueueMessage).chunks).toHaveLength(50);
    expect((calls[2][0] as EmbedQueueMessage).chunks).toHaveLength(20);
  });

  it("sends no messages for empty chunks", async () => {
    const queue = mockQueue();
    await enqueueForEmbedding(queue, "sess-1", []);
    expect(queue.send).not.toHaveBeenCalled();
  });

  it("maps chunk fields to message format correctly", async () => {
    const queue = mockQueue();
    const chunk = makeChunk("sess-1:3:0", 3, "test text content");
    chunk.owner = "geoff";
    chunk.project = "my-project";
    await enqueueForEmbedding(queue, "sess-1", [chunk]);
    const msg = (queue.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as EmbedQueueMessage;
    expect(msg.chunks[0]).toEqual({
      chunkId: "sess-1:3:0",
      text: "test text content",
      sessionId: "sess-1",
      owner: "geoff",
      project: "my-project",
      turnIndex: 3,
    });
  });

  it("propagates queue errors to caller", async () => {
    const queue = {
      send: vi.fn().mockRejectedValue(new Error("Queue full")),
    } as unknown as Queue<EmbedQueueMessage>;
    const chunks = [makeChunk("c1", 1)];
    await expect(enqueueForEmbedding(queue, "sess-1", chunks)).rejects.toThrow("Queue full");
  });

  it("handles exactly 50 chunks in one message", async () => {
    const queue = mockQueue();
    const chunks = Array.from({ length: 50 }, (_, i) => makeChunk(`c${i}`, i));
    await enqueueForEmbedding(queue, "sess-1", chunks);
    expect(queue.send).toHaveBeenCalledTimes(1);
    const msg = (queue.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as EmbedQueueMessage;
    expect(msg.chunks).toHaveLength(50);
  });
});
