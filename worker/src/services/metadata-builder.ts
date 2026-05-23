import type { HookContext } from "../types/envelope.js";
import type { SessionMetadata } from "../types/metadata.js";
import type { TranscriptParseResult } from "./transcript-parser.js";
import { buildR2KeyPrefix, sanitizeProjectName } from "./r2-key.js";

/**
 * Merge hook context and transcript parse results into a complete
 * SessionMetadata object ready for D1 insertion and R2 meta.json.
 *
 * Hook values take precedence over parser-extracted values for
 * overlapping fields (git_branch, entrypoint, etc.).
 *
 * @param hookContext  – Fields from the IngestEnvelope.hook
 * @param parserResult – Output of parseTranscript()
 * @param now          – Optional ISO 8601 timestamp for ingested_at (testability)
 */
export function buildMetadata(
  hookContext: HookContext,
  parserResult: TranscriptParseResult,
  now?: string,
): SessionMetadata {
  const ingestedAt = now ?? new Date().toISOString();

  // Derive project name from hook's project_dir, falling back to cwd
  const project =
    sanitizeProjectName(hookContext.project_dir) ||
    sanitizeProjectName(hookContext.cwd) ||
    "unknown";

  // Timestamps: prefer parser-extracted, require at least ingested_at
  const timestampStart = parserResult.timestamp_start ?? ingestedAt;
  const timestampEnd = parserResult.timestamp_end ?? ingestedAt;

  // R2 key prefix from existing utility
  const r2KeyPrefix = buildR2KeyPrefix(
    hookContext.owner,
    hookContext.project_dir,
    hookContext.cwd,
    hookContext.session_id,
    timestampStart,
  );

  // Models: merge model_at_start from hook into parser's model list
  const modelSet = new Set(parserResult.models);
  if (hookContext.model_at_start) {
    modelSet.add(hookContext.model_at_start);
  }
  const models = [...modelSet];

  // Primary model: parser's pick, or fall back to model_at_start
  const primaryModel = parserResult.primary_model ?? hookContext.model_at_start ?? "unknown";

  return {
    session_id: hookContext.session_id,
    owner: hookContext.owner,
    project,
    r2_key_prefix: r2KeyPrefix,
    timestamp_start: timestampStart,
    timestamp_end: timestampEnd,
    ingested_at: ingestedAt,

    // Hook values preferred; parser values as fallback
    cwd: hookContext.cwd ?? parserResult.cwd_from_transcript,
    git_branch: hookContext.git_branch ?? parserResult.git_branch_from_transcript,
    entrypoint: hookContext.entrypoint ?? parserResult.entrypoint_from_transcript,
    permission_mode: hookContext.permission_mode ?? parserResult.permission_mode_from_transcript,
    session_end_source: hookContext.session_end_source ?? null,
    claude_code_version:
      hookContext.claude_code_version ?? parserResult.claude_code_version_from_transcript,

    models,
    primary_model: primaryModel,
    thinking_used: parserResult.thinking_used,
    service_tier: parserResult.service_tier,

    total_input_tokens: parserResult.total_input_tokens,
    total_output_tokens: parserResult.total_output_tokens,
    total_cache_creation_tokens: parserResult.total_cache_creation_tokens,
    total_cache_read_tokens: parserResult.total_cache_read_tokens,

    message_count: parserResult.message_count,
    user_messages: parserResult.user_messages,
    assistant_messages: parserResult.assistant_messages,
    turn_count: parserResult.turn_count,
    total_duration_ms: parserResult.total_duration_ms,

    tool_usage: parserResult.tool_usage,
    subagent_count: parserResult.subagent_count,
    subagent_types: parserResult.subagent_types.length > 0 ? parserResult.subagent_types : null,
    stop_reasons: parserResult.stop_reasons.length > 0 ? parserResult.stop_reasons : null,
    transcript_bytes: parserResult.transcript_bytes,
  };
}
