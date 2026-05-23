import { ParseError } from "../errors.js";

/**
 * Subset of SessionMetadata produced by parsing the transcript alone.
 * Hook-derived fields (cwd, git_branch, permission_mode, etc.) are NOT
 * included — those are merged by the metadata builder.
 */
export interface TranscriptParseResult {
  // Timestamps
  timestamp_start: string | null;
  timestamp_end: string | null;

  // Metadata extracted from first user record
  session_id_from_transcript: string | null;
  cwd_from_transcript: string | null;
  git_branch_from_transcript: string | null;
  entrypoint_from_transcript: string | null;
  permission_mode_from_transcript: string | null;
  claude_code_version_from_transcript: string | null;

  // Model info
  models: string[];
  primary_model: string | null;
  thinking_used: boolean;
  service_tier: string | null;

  // Token totals
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;

  // Counters
  message_count: number;
  user_messages: number;
  assistant_messages: number;
  turn_count: number;
  total_duration_ms: number;

  // Tool usage: tool_name → invocation count
  tool_usage: Record<string, number>;

  // Subagent tracking
  subagent_count: number;
  subagent_types: string[];

  // Stop reasons
  stop_reasons: string[];

  // Size
  transcript_bytes: number;
}

interface Accumulator {
  timestamps: string[];
  modelCounts: Map<string, number>;
  toolCounts: Map<string, number>;
  stopReasons: Set<string>;
  subagentIds: Set<string>;
  thinkingUsed: boolean;
  serviceTier: string | null;

  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;

  messageCount: number;
  userMessages: number;
  assistantMessages: number;
  turnCount: number;
  totalDurationMs: number;

  // First-record metadata
  sessionId: string | null;
  cwd: string | null;
  gitBranch: string | null;
  entrypoint: string | null;
  permissionMode: string | null;
  version: string | null;

  metadataExtracted: boolean;
}

function createAccumulator(): Accumulator {
  return {
    timestamps: [],
    modelCounts: new Map(),
    toolCounts: new Map(),
    stopReasons: new Set(),
    subagentIds: new Set(),
    thinkingUsed: false,
    serviceTier: null,

    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheCreationTokens: 0,
    totalCacheReadTokens: 0,

    messageCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    turnCount: 0,
    totalDurationMs: 0,

    sessionId: null,
    cwd: null,
    gitBranch: null,
    entrypoint: null,
    permissionMode: null,
    version: null,
    metadataExtracted: false,
  };
}

function collectTimestamp(acc: Accumulator, record: Record<string, unknown>): void {
  const ts = record["timestamp"];
  if (typeof ts === "string" && ts.length > 0) {
    acc.timestamps.push(ts);
  }
}

function processUserRecord(acc: Accumulator, record: Record<string, unknown>): void {
  acc.messageCount++;
  acc.userMessages++;

  // Extract metadata from first user record
  if (!acc.metadataExtracted) {
    if (typeof record["sessionId"] === "string") acc.sessionId = record["sessionId"];
    if (typeof record["cwd"] === "string") acc.cwd = record["cwd"];
    if (typeof record["gitBranch"] === "string") acc.gitBranch = record["gitBranch"];
    if (typeof record["entrypoint"] === "string") acc.entrypoint = record["entrypoint"];
    if (typeof record["permissionMode"] === "string") acc.permissionMode = record["permissionMode"];
    if (typeof record["version"] === "string") acc.version = record["version"];
    acc.metadataExtracted = true;
  }

  // Subagent detection
  if (record["isSidechain"] === true && typeof record["agentId"] === "string") {
    acc.subagentIds.add(record["agentId"]);
  }
}

function processAssistantRecord(acc: Accumulator, record: Record<string, unknown>): void {
  const msg = record["message"] as Record<string, unknown> | undefined;
  if (!msg) return;

  const model = msg["model"];
  const isApiError = record["isApiErrorMessage"] === true;

  // Filter synthetic error records entirely
  if (typeof model === "string" && model === "<synthetic>" && isApiError) {
    return;
  }

  acc.messageCount++;
  acc.assistantMessages++;

  // Model tracking
  if (typeof model === "string") {
    acc.modelCounts.set(model, (acc.modelCounts.get(model) ?? 0) + 1);
  }

  // Token usage
  const usage = msg["usage"] as Record<string, unknown> | undefined;
  if (usage) {
    if (typeof usage["input_tokens"] === "number") acc.totalInputTokens += usage["input_tokens"];
    if (typeof usage["output_tokens"] === "number") acc.totalOutputTokens += usage["output_tokens"];
    if (typeof usage["cache_creation_input_tokens"] === "number") {
      acc.totalCacheCreationTokens += usage["cache_creation_input_tokens"];
    }
    if (typeof usage["cache_read_input_tokens"] === "number") {
      acc.totalCacheReadTokens += usage["cache_read_input_tokens"];
    }
    // Service tier — take last seen
    if (typeof usage["service_tier"] === "string") {
      acc.serviceTier = usage["service_tier"];
    }
  }

  // Stop reason
  const stopReason = msg["stop_reason"];
  if (typeof stopReason === "string") {
    acc.stopReasons.add(stopReason);
  }

  // Content blocks — tools and thinking
  const content = msg["content"];
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if (b["type"] === "tool_use" && typeof b["name"] === "string") {
          acc.toolCounts.set(b["name"], (acc.toolCounts.get(b["name"]) ?? 0) + 1);
        }
        if (b["type"] === "thinking") {
          acc.thinkingUsed = true;
        }
      }
    }
  }
}

function processSystemRecord(acc: Accumulator, record: Record<string, unknown>): void {
  if (record["subtype"] === "turn_duration") {
    acc.turnCount++;
    const duration = record["durationMs"];
    if (typeof duration === "number") {
      acc.totalDurationMs += duration;
    }
  }
  // Other system subtypes: skip
}

/**
 * Parse a JSONL transcript string in a single pass and extract all
 * metrics needed for SessionMetadata.
 *
 * Malformed lines are silently skipped. If zero valid lines are found,
 * a ParseError is thrown.
 */
export function parseTranscript(transcript: string): TranscriptParseResult {
  const acc = createAccumulator();
  const bytes = new TextEncoder().encode(transcript).byteLength;
  let validLines = 0;

  const lines = transcript.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    let record: Record<string, unknown>;
    try {
      record = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // Malformed JSON — skip
      continue;
    }

    if (typeof record !== "object" || record === null) continue;

    validLines++;
    const type = record["type"];

    collectTimestamp(acc, record);

    switch (type) {
      case "user":
        processUserRecord(acc, record);
        break;
      case "assistant":
        processAssistantRecord(acc, record);
        break;
      case "system":
        processSystemRecord(acc, record);
        break;
      // progress, queue-operation, file-history-snapshot, summary, last-prompt: skip
      default:
        break;
    }
  }

  if (validLines === 0) {
    throw new ParseError("Transcript contains zero valid JSON lines");
  }

  // Determine primary model (most assistant messages)
  let primaryModel: string | null = null;
  let maxCount = 0;
  for (const [model, count] of acc.modelCounts) {
    if (count > maxCount) {
      maxCount = count;
      primaryModel = model;
    }
  }

  // Sort timestamps to get start/end
  const sortedTs = acc.timestamps.sort();

  return {
    timestamp_start: sortedTs[0] ?? null,
    timestamp_end: sortedTs[sortedTs.length - 1] ?? null,

    session_id_from_transcript: acc.sessionId,
    cwd_from_transcript: acc.cwd,
    git_branch_from_transcript: acc.gitBranch,
    entrypoint_from_transcript: acc.entrypoint,
    permission_mode_from_transcript: acc.permissionMode,
    claude_code_version_from_transcript: acc.version,

    models: [...acc.modelCounts.keys()],
    primary_model: primaryModel,
    thinking_used: acc.thinkingUsed,
    service_tier: acc.serviceTier,

    total_input_tokens: acc.totalInputTokens,
    total_output_tokens: acc.totalOutputTokens,
    total_cache_creation_tokens: acc.totalCacheCreationTokens,
    total_cache_read_tokens: acc.totalCacheReadTokens,

    message_count: acc.messageCount,
    user_messages: acc.userMessages,
    assistant_messages: acc.assistantMessages,
    turn_count: acc.turnCount,
    total_duration_ms: acc.totalDurationMs,

    tool_usage: Object.fromEntries(acc.toolCounts),
    subagent_count: acc.subagentIds.size,
    subagent_types: [...acc.subagentIds],
    stop_reasons: [...acc.stopReasons],
    transcript_bytes: bytes,
  };
}
