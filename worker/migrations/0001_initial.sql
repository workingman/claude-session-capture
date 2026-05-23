CREATE TABLE sessions (
    session_id          TEXT PRIMARY KEY,
    project             TEXT NOT NULL,
    r2_key_prefix       TEXT NOT NULL,
    timestamp_start     TEXT NOT NULL,
    timestamp_end       TEXT NOT NULL,
    ingested_at         TEXT NOT NULL,
    cwd                 TEXT,
    git_branch          TEXT,
    entrypoint          TEXT,
    permission_mode     TEXT,
    session_end_source  TEXT,
    claude_code_version TEXT,
    models              TEXT NOT NULL,
    primary_model       TEXT NOT NULL,
    thinking_used       INTEGER NOT NULL DEFAULT 0,
    service_tier        TEXT,
    total_input_tokens          INTEGER NOT NULL DEFAULT 0,
    total_output_tokens         INTEGER NOT NULL DEFAULT 0,
    total_cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    total_cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    message_count       INTEGER NOT NULL DEFAULT 0,
    user_messages       INTEGER NOT NULL DEFAULT 0,
    assistant_messages  INTEGER NOT NULL DEFAULT 0,
    turn_count          INTEGER NOT NULL DEFAULT 0,
    total_duration_ms   INTEGER NOT NULL DEFAULT 0,
    tool_usage          TEXT NOT NULL,
    subagent_count      INTEGER NOT NULL DEFAULT 0,
    subagent_types      TEXT,
    stop_reasons        TEXT,
    transcript_bytes    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_sessions_project    ON sessions(project);
CREATE INDEX idx_sessions_timestamp  ON sessions(timestamp_start);
CREATE INDEX idx_sessions_model      ON sessions(primary_model);
CREATE INDEX idx_sessions_thinking   ON sessions(thinking_used);
