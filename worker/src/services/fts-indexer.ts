/**
 * FTS indexer — inserts chunks into D1 for BM25 full-text search.
 * Inserts into both the chunks table and chunks_fts table.
 */

import type { Chunk } from "./chunker.js";

const INSERT_CHUNK_SQL = `INSERT OR IGNORE INTO chunks
  (chunk_id, session_id, turn_index, chunk_index, text, owner, project, timestamp, indexed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_FTS_SQL = `INSERT OR IGNORE INTO chunks_fts
  (chunk_id, session_id, text, owner, project)
  VALUES (?, ?, ?, ?, ?)`;

export async function indexChunksToFts(db: D1Database, chunks: Chunk[]): Promise<void> {
  if (chunks.length === 0) return;

  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  for (const c of chunks) {
    stmts.push(
      db.prepare(INSERT_CHUNK_SQL).bind(
        c.chunk_id,
        c.session_id,
        c.turn_index,
        c.chunk_index,
        c.text,
        c.owner,
        c.project,
        c.timestamp,
        now,
      ),
    );
    stmts.push(
      db.prepare(INSERT_FTS_SQL).bind(
        c.chunk_id,
        c.session_id,
        c.text,
        c.owner,
        c.project,
      ),
    );
  }

  // D1 batch: up to 500 statements per batch
  const batchSize = 500;
  for (let i = 0; i < stmts.length; i += batchSize) {
    await db.batch(stmts.slice(i, i + batchSize));
  }
}
