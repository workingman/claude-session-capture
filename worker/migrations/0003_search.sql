-- Chunks table: tracks indexed turn-level chunks for search
CREATE TABLE chunks (
    chunk_id    TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL,
    turn_index  INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    text        TEXT NOT NULL,
    owner       TEXT NOT NULL,
    project     TEXT NOT NULL,
    timestamp   TEXT NOT NULL DEFAULT '',
    indexed_at  TEXT NOT NULL
);

CREATE INDEX idx_chunks_session ON chunks(session_id);

-- FTS5 virtual table for BM25 keyword search over chunks
-- Using standalone mode (no content= sync) so we insert into both tables explicitly.
CREATE VIRTUAL TABLE chunks_fts USING fts5(
    chunk_id,
    session_id,
    text,
    owner,
    project
);
