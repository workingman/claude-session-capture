import type { Env } from "../index.js";
import type { EmbedQueueMessage } from "../types/search.js";

const MAX_CHUNKS_PER_MESSAGE = 50;
const DEFAULT_BATCH_SIZE = 1000;

interface ChunkRow {
  chunk_id: string;
  session_id: string;
  turn_index: number;
  text: string;
  owner: string;
  project: string;
}

/**
 * POST /admin/reembed — re-enqueue every existing chunk to the embed queue.
 *
 * Used when switching embedding models or rebuilding Vectorize from scratch.
 * Does not touch D1 or FTS. Chunks stream through the existing embed consumer,
 * which upserts into whatever Vectorize index is currently bound.
 *
 * Body: { cursor?: string, limit?: number }
 *   cursor — last chunk_id processed (for pagination); omit on first call
 *   limit  — max chunks to enqueue this call (default 1000)
 *
 * Returns { enqueued, nextCursor } so the caller can iterate until done.
 */
export async function handleReembed(request: Request, env: Env): Promise<Response> {
  let body: { cursor?: string; limit?: number } = {};
  try {
    const text = await request.text();
    if (text.length > 0) body = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const limit = Math.min(Math.max(body.limit ?? DEFAULT_BATCH_SIZE, 1), 5000);
  const cursor = body.cursor ?? "";

  const result = await env.DB.prepare(
    `SELECT chunk_id, session_id, turn_index, text, owner, project
     FROM chunks
     WHERE chunk_id > ?
     ORDER BY chunk_id
     LIMIT ?`,
  )
    .bind(cursor, limit)
    .all<ChunkRow>();

  const rows = result.results ?? [];
  if (rows.length === 0) {
    return Response.json({ enqueued: 0, nextCursor: null, done: true });
  }

  // Group by session for message batching
  const bySession = new Map<string, ChunkRow[]>();
  for (const row of rows) {
    const arr = bySession.get(row.session_id) ?? [];
    arr.push(row);
    bySession.set(row.session_id, arr);
  }

  let enqueued = 0;
  for (const [sessionId, chunks] of bySession) {
    for (let i = 0; i < chunks.length; i += MAX_CHUNKS_PER_MESSAGE) {
      const batch = chunks.slice(i, i + MAX_CHUNKS_PER_MESSAGE);
      const message: EmbedQueueMessage = {
        sessionId,
        chunks: batch.map((c) => ({
          chunkId: c.chunk_id,
          text: c.text,
          sessionId: c.session_id,
          owner: c.owner,
          project: c.project,
          turnIndex: c.turn_index,
        })),
      };
      await env.EMBED_QUEUE.send(message);
      enqueued += batch.length;
    }
  }

  const nextCursor = rows[rows.length - 1].chunk_id;
  const done = rows.length < limit;
  return Response.json({ enqueued, nextCursor, done });
}
