import type { Env } from "../index.js";
import type { EmbedQueueMessage } from "../types/search.js";
import type { Chunk } from "../services/chunker.js";
import { chunkTranscript } from "../services/chunker.js";
import { indexChunksToFts } from "../services/fts-indexer.js";

const MAX_CHUNKS_PER_MESSAGE = 50;
const DEFAULT_BATCH_SIZE = 10;
const MAX_BATCH_SIZE = 100;

interface ReindexBody {
  owner?: string;
  project?: string;
  batchSize?: number;
}

interface UnindexedSession {
  session_id: string;
  r2_key_prefix: string;
  owner: string;
  project: string;
}

/**
 * Enqueue chunks for embedding via the embed queue.
 * Batches into messages of MAX_CHUNKS_PER_MESSAGE chunks each.
 */
async function enqueueChunks(
  queue: Queue<EmbedQueueMessage>,
  sessionId: string,
  chunks: Chunk[],
): Promise<void> {
  if (chunks.length === 0) return;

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
    await queue.send(message);
  }
}

/**
 * Query D1 for sessions that have no chunks (unindexed).
 * Applies optional owner/project filters and LIMIT for batch size.
 */
async function findUnindexedSessions(
  db: D1Database,
  batchSize: number,
  owner?: string,
  project?: string,
): Promise<UnindexedSession[]> {
  let sql = `SELECT s.session_id, s.r2_key_prefix, s.owner, s.project
    FROM sessions s
    LEFT JOIN (SELECT DISTINCT session_id FROM chunks) c
      ON s.session_id = c.session_id
    WHERE c.session_id IS NULL`;

  const binds: (string | number)[] = [];

  if (owner) {
    sql += " AND s.owner = ?";
    binds.push(owner);
  }
  if (project) {
    sql += " AND s.project = ?";
    binds.push(project);
  }

  sql += " LIMIT ?";
  binds.push(batchSize);

  const result = await db.prepare(sql).bind(...binds).all<UnindexedSession>();
  return result.results ?? [];
}

/**
 * Check if a session already has chunks in D1 (race-condition safety).
 */
async function sessionHasChunks(db: D1Database, sessionId: string): Promise<boolean> {
  const result = await db
    .prepare("SELECT 1 FROM chunks WHERE session_id = ? LIMIT 1")
    .bind(sessionId)
    .first<{ 1: number }>();
  return result !== null;
}

/**
 * POST /admin/reindex handler.
 *
 * Finds sessions without chunks, fetches their transcripts from R2,
 * chunks them, indexes to FTS, and enqueues for embedding.
 */
export async function handleReindex(request: Request, env: Env): Promise<Response> {
  let body: ReindexBody = {};
  try {
    const text = await request.text();
    if (text.length > 0) {
      body = JSON.parse(text);
    }
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const batchSize = Math.min(
    Math.max(body.batchSize ?? DEFAULT_BATCH_SIZE, 1),
    MAX_BATCH_SIZE,
  );

  let indexed = 0;
  let skipped = 0;
  let errors = 0;

  try {
    const sessions = await findUnindexedSessions(
      env.DB,
      batchSize,
      body.owner,
      body.project,
    );

    for (const session of sessions) {
      try {
        // Race-condition safety: check if chunks appeared since query
        if (await sessionHasChunks(env.DB, session.session_id)) {
          skipped++;
          continue;
        }

        // Fetch raw transcript from R2
        const r2Key = `${session.r2_key_prefix}raw.jsonl`;
        const obj = await env.TRANSCRIPTS.get(r2Key);
        if (!obj) {
          console.error(`Reindex: R2 object not found for ${session.session_id}: ${r2Key}`);
          errors++;
          continue;
        }

        const transcript = await obj.text();
        if (!transcript || transcript.length === 0) {
          console.error(`Reindex: empty transcript for ${session.session_id}`);
          errors++;
          continue;
        }

        // Chunk the transcript
        const chunks = chunkTranscript(
          transcript,
          session.session_id,
          session.owner,
          session.project,
        );

        if (chunks.length === 0) {
          // No chunks produced — still counts as indexed (empty session)
          indexed++;
          continue;
        }

        // Index chunks to FTS
        await indexChunksToFts(env.DB, chunks);

        // Enqueue for embedding
        if (env.EMBED_QUEUE) {
          await enqueueChunks(env.EMBED_QUEUE, session.session_id, chunks);
        }

        indexed++;
      } catch (err) {
        console.error(`Reindex: error processing ${session.session_id}:`, err);
        errors++;
      }
    }
  } catch (err) {
    console.error("Reindex: query error:", err);
    return Response.json({ error: "internal error" }, { status: 500 });
  }

  return Response.json({ status: "ok", indexed, skipped, errors });
}
