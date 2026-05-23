import { StorageError } from "../errors.js";
import type { SessionMetadata } from "../types/metadata.js";

const INSERT_SQL = `INSERT OR IGNORE INTO sessions (
  session_id,
  owner,
  project,
  r2_key_prefix,
  timestamp_start,
  timestamp_end,
  ingested_at,
  cwd,
  git_branch,
  entrypoint,
  permission_mode,
  session_end_source,
  claude_code_version,
  models,
  primary_model,
  thinking_used,
  service_tier,
  total_input_tokens,
  total_output_tokens,
  total_cache_creation_tokens,
  total_cache_read_tokens,
  message_count,
  user_messages,
  assistant_messages,
  turn_count,
  total_duration_ms,
  tool_usage,
  subagent_count,
  subagent_types,
  stop_reasons,
  transcript_bytes
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/**
 * Insert a session row into D1. Uses INSERT OR IGNORE for idempotency --
 * duplicate session_id inserts succeed silently.
 */
export async function insertSession(db: D1Database, metadata: SessionMetadata): Promise<void> {
  const params = [
    metadata.session_id,
    metadata.owner,
    metadata.project,
    metadata.r2_key_prefix,
    metadata.timestamp_start,
    metadata.timestamp_end,
    metadata.ingested_at,
    metadata.cwd,
    metadata.git_branch,
    metadata.entrypoint,
    metadata.permission_mode,
    metadata.session_end_source,
    metadata.claude_code_version,
    JSON.stringify(metadata.models),
    metadata.primary_model,
    metadata.thinking_used ? 1 : 0,
    metadata.service_tier,
    metadata.total_input_tokens,
    metadata.total_output_tokens,
    metadata.total_cache_creation_tokens,
    metadata.total_cache_read_tokens,
    metadata.message_count,
    metadata.user_messages,
    metadata.assistant_messages,
    metadata.turn_count,
    metadata.total_duration_ms,
    JSON.stringify(metadata.tool_usage),
    metadata.subagent_count,
    metadata.subagent_types ? JSON.stringify(metadata.subagent_types) : null,
    metadata.stop_reasons ? JSON.stringify(metadata.stop_reasons) : null,
    metadata.transcript_bytes,
  ];

  try {
    await db
      .prepare(INSERT_SQL)
      .bind(...params)
      .run();
  } catch (err) {
    throw new StorageError("D1 write failed", { cause: err });
  }
}
