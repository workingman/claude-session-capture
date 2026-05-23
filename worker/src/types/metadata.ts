/** Session metadata stored in D1 and as meta.json in R2.
 *  Field names match D1 column names (snake_case). */
export interface SessionMetadata {
  session_id: string;
  owner: string;
  project: string;
  r2_key_prefix: string;
  timestamp_start: string;
  timestamp_end: string;
  ingested_at: string;
  cwd: string | null;
  git_branch: string | null;
  entrypoint: string | null;
  permission_mode: string | null;
  session_end_source: string | null;
  claude_code_version: string | null;
  models: string[];
  primary_model: string;
  thinking_used: boolean;
  service_tier: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  message_count: number;
  user_messages: number;
  assistant_messages: number;
  turn_count: number;
  total_duration_ms: number;
  tool_usage: Record<string, number>;
  subagent_count: number;
  subagent_types: string[] | null;
  stop_reasons: string[] | null;
  transcript_bytes: number;
}
