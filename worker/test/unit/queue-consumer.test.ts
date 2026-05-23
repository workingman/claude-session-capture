import { describe, it, expect, vi } from "vitest";
import { handleQueue } from "../../src/handlers/queue.js";
import type { Env } from "../../src/index.js";
import type { EmbedQueueMessage } from "../../src/types/search.js";

function makeMessage(
  chunks: EmbedQueueMessage["chunks"],
  sessionId = "sess-1",
): { body: EmbedQueueMessage; ack: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn> } {
  return {
    body: { sessionId, chunks },
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

function makeChunkPayload(id: string, turnIndex: number) {
  return {
    chunkId: id,
    text: `chunk text for ${id}`,
    sessionId: "sess-1",
    owner: "testowner",
    project: "testproj",
    turnIndex,
  };
}

function makeBatch(
  messages: ReturnType<typeof makeMessage>[],
): MessageBatch<EmbedQueueMessage> {
  return {
    messages: messages as unknown as Message<EmbedQueueMessage>[],
    queue: "test-queue",
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<EmbedQueueMessage>;
}

function mockEnv(overrides: { aiError?: boolean; vectorizeError?: boolean } = {}) {
  const ai = {
    run: vi.fn(async (_model: string, opts: { text: string[] }) => ({
      data: opts.text.map(() => new Array(768).fill(0.1)),
    })),
  };
  if (overrides.aiError) {
    ai.run = vi.fn().mockRejectedValue(new Error("AI unavailable"));
  }

  const vectorize = {
    upsert: vi.fn().mockResolvedValue({ count: 0 }),
  };
  if (overrides.vectorizeError) {
    vectorize.upsert = vi.fn().mockRejectedValue(new Error("Vectorize down"));
  }

  return {
    AI: ai,
    VECTORIZE: vectorize,
  } as unknown as Env;
}

describe("Queue consumer handler", () => {
  it("processes a single message: embeds and upserts", async () => {
    const env = mockEnv();
    const msg = makeMessage([makeChunkPayload("c1", 1), makeChunkPayload("c2", 2)]);
    const batch = makeBatch([msg]);

    await handleQueue(batch, env);

    expect(env.AI.run).toHaveBeenCalledTimes(1);
    expect((env.VECTORIZE as unknown as { upsert: ReturnType<typeof vi.fn> }).upsert).toHaveBeenCalledTimes(1);
    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it("processes multiple messages independently", async () => {
    const env = mockEnv();
    const msg1 = makeMessage([makeChunkPayload("c1", 1)]);
    const msg2 = makeMessage([makeChunkPayload("c2", 2)], "sess-2");
    const batch = makeBatch([msg1, msg2]);

    await handleQueue(batch, env);

    expect(msg1.ack).toHaveBeenCalledTimes(1);
    expect(msg2.ack).toHaveBeenCalledTimes(1);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
  });

  it("retries failed message while acking successful ones", async () => {
    const env = mockEnv();
    // Make AI fail on second call
    let callCount = 0;
    (env.AI as unknown as { run: ReturnType<typeof vi.fn> }).run = vi.fn(async (_m: string, opts: { text: string[] }) => {
      callCount++;
      if (callCount === 2) throw new Error("AI failed");
      return { data: opts.text.map(() => new Array(768).fill(0.1)) };
    });

    const msg1 = makeMessage([makeChunkPayload("c1", 1)]);
    const msg2 = makeMessage([makeChunkPayload("c2", 2)]);
    const batch = makeBatch([msg1, msg2]);

    await handleQueue(batch, env);

    expect(msg1.ack).toHaveBeenCalledTimes(1);
    expect(msg1.retry).not.toHaveBeenCalled();
    expect(msg2.ack).not.toHaveBeenCalled();
    expect(msg2.retry).toHaveBeenCalledTimes(1);
  });

  it("retries on vectorize failure", async () => {
    const env = mockEnv({ vectorizeError: true });
    const msg = makeMessage([makeChunkPayload("c1", 1)]);
    const batch = makeBatch([msg]);

    await handleQueue(batch, env);

    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).toHaveBeenCalledTimes(1);
  });

  it("acks message with empty chunks (no-op)", async () => {
    const env = mockEnv();
    const msg = makeMessage([]);
    const batch = makeBatch([msg]);

    await handleQueue(batch, env);

    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("builds correct ChunkVector metadata from message", async () => {
    const env = mockEnv();
    const chunk = {
      chunkId: "sess-1:3:0",
      text: "test content",
      sessionId: "sess-1",
      owner: "geoff",
      project: "my-project",
      turnIndex: 3,
    };
    const msg = makeMessage([chunk]);
    const batch = makeBatch([msg]);

    await handleQueue(batch, env);

    const upsertCall = (env.VECTORIZE as unknown as { upsert: ReturnType<typeof vi.fn> }).upsert.mock.calls[0][0];
    expect(upsertCall[0].id).toBe("sess-1:3:0");
    expect(upsertCall[0].values).toHaveLength(768);
    expect(upsertCall[0].metadata).toEqual({
      session_id: "sess-1",
      owner: "geoff",
      project: "my-project",
      turn_index: 3,
    });
  });
});
