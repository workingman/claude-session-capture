// ── Content block types within assistant messages ──

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: unknown;
}

export interface ThinkingBlock {
  type: "thinking";
  thinking: string;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock | ThinkingBlock;

// ── Token usage within assistant messages ──

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

// ── JSONL record types (discriminated union on `type`) ──

export interface UserRecord {
  type: "user";
  version?: string;
  cwd?: string;
  gitBranch?: string;
  sessionId?: string;
  entrypoint?: string;
  permissionMode?: string;
  isSidechain?: boolean;
  agentId?: string;
  message: {
    role: "user";
    content: unknown;
  };
}

export interface AssistantRecord {
  type: "assistant";
  isApiErrorMessage?: boolean;
  message: {
    role: "assistant";
    model: string;
    usage: TokenUsage;
    stop_reason: "end_turn" | "tool_use" | null;
    content: ContentBlock[];
  };
}

export interface SystemRecord {
  type: "system";
  message: {
    role: "system";
    content: unknown;
  };
}

export interface ProgressRecord {
  type: "progress";
}

export interface QueueOperationRecord {
  type: "queue-operation";
}

export interface FileHistorySnapshotRecord {
  type: "file-history-snapshot";
}

export interface SummaryRecord {
  type: "summary";
}

export interface LastPromptRecord {
  type: "last-prompt";
}

/** Discriminated union of all 8 JSONL record types */
export type TranscriptRecord =
  | UserRecord
  | AssistantRecord
  | SystemRecord
  | ProgressRecord
  | QueueOperationRecord
  | FileHistorySnapshotRecord
  | SummaryRecord
  | LastPromptRecord;

// ── Type guards ──

export function isUserRecord(record: TranscriptRecord): record is UserRecord {
  return record.type === "user";
}

export function isAssistantRecord(record: TranscriptRecord): record is AssistantRecord {
  return record.type === "assistant";
}

export function isSystemRecord(record: TranscriptRecord): record is SystemRecord {
  return record.type === "system";
}

/** Returns true for record types that carry extraction-relevant fields */
export function isExtractionRelevant(
  record: TranscriptRecord,
): record is UserRecord | AssistantRecord | SystemRecord {
  return record.type === "user" || record.type === "assistant" || record.type === "system";
}
