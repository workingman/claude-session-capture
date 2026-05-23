import type { Env } from "../index.js";
import type { EmbedQueueMessage } from "../types/search.js";
import { embedTexts } from "../services/embedding.js";
import { upsertChunkVectors, type ChunkVector } from "../services/vector-indexer.js";

/**
 * Queue consumer handler for the embedding pipeline.
 * Processes each message independently: embed chunk texts, upsert vectors.
 * Per-message error handling: ack on success, retry on failure.
 */
export async function handleQueue(
  batch: MessageBatch<EmbedQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { chunks } = message.body;

      if (chunks.length === 0) {
        message.ack();
        continue;
      }

      const texts = chunks.map((c) => c.text);
      const embeddings = await embedTexts(env.AI, texts);

      const vectors: ChunkVector[] = chunks.map((chunk, i) => ({
        id: chunk.chunkId,
        values: embeddings[i],
        metadata: {
          session_id: chunk.sessionId,
          owner: chunk.owner,
          project: chunk.project,
          turn_index: chunk.turnIndex,
        },
      }));

      await upsertChunkVectors(env.VECTORIZE, vectors);
      message.ack();
    } catch {
      message.retry();
    }
  }
}
