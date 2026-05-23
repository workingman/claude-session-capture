/**
 * Turn grouper — shared logic for grouping JSONL transcript records into
 * conversational turns. Used by both the transcript renderer and the chunker.
 */

// ── Types ──────────────────────────────────────────────────────────────

export interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | ContentBlock[];
  is_error?: boolean;
}

export interface TranscriptRecord {
  type: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  agentId?: string;
  isApiErrorMessage?: boolean;
  message?: {
    role: string;
    model?: string;
    stop_reason?: string | null;
    usage?: {
      input_tokens: number;
      output_tokens: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
    content?: string | ContentBlock[];
  };
}

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  isError?: boolean;
}

export interface Turn {
  index: number;
  timestamp?: string;
  prompt: string;
  thinking: string[];
  toolCalls: ToolCall[];
  intermediateText: string[];
  response: string;
}

// ── Public API ─────────────────────────────────────────────────────────

export function parseRecords(jsonl: string): TranscriptRecord[] {
  const records: TranscriptRecord[] = [];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as TranscriptRecord);
    } catch {
      // skip malformed lines
    }
  }
  return records;
}

export function groupIntoTurns(records: TranscriptRecord[]): Turn[] {
  const conversational = records.filter(isConversationalRecord);
  const turns: Turn[] = [];
  let current: Turn | null = null;
  let pendingToolCalls: Map<string, ToolCall> = new Map();

  for (const rec of conversational) {
    if (rec.isApiErrorMessage) continue;

    if (isRealUserPrompt(rec)) {
      if (current) turns.push(current);
      current = {
        index: turns.length + 1,
        timestamp: rec.timestamp,
        prompt: extractTextContent(rec.message?.content),
        thinking: [],
        toolCalls: [],
        intermediateText: [],
        response: "",
      };
      pendingToolCalls = new Map();
      continue;
    }

    if (!current) continue;

    if (rec.type === "assistant") {
      const blocks = Array.isArray(rec.message?.content) ? rec.message!.content : [];

      for (const block of blocks) {
        if (block.type === "thinking" && block.thinking) {
          current.thinking.push(block.thinking);
        } else if (block.type === "tool_use") {
          const tc: ToolCall = {
            name: block.name ?? "unknown",
            input: block.input ?? {},
          };
          current.toolCalls.push(tc);
          if (block.id) pendingToolCalls.set(block.id, tc);
        } else if (block.type === "text" && block.text) {
          if (rec.message?.stop_reason === "end_turn") {
            current.response += (current.response ? "\n\n" : "") + block.text;
          } else {
            current.intermediateText.push(block.text);
          }
        }
      }
    }

    if (rec.type === "user" && Array.isArray(rec.message?.content)) {
      for (const block of rec.message!.content as ContentBlock[]) {
        if (block.type === "tool_result") {
          const tc = block.tool_use_id ? pendingToolCalls.get(block.tool_use_id) : undefined;
          const resultText = extractToolResultContent(block);
          if (tc) {
            tc.result = resultText;
            tc.isError = block.is_error ?? false;
          }
        }
      }
    }
  }

  if (current) turns.push(current);
  return turns;
}

// ── Content extraction (exported for use by chunker) ──────────────────

export function extractTextContent(content: string | ContentBlock[] | undefined): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text!)
      .join("\n\n");
  }
  return "";
}

export function extractToolResultContent(block: ContentBlock): string {
  if (typeof block.content === "string") return block.content;
  if (Array.isArray(block.content)) {
    return block.content
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text!)
      .join("\n");
  }
  return JSON.stringify(block.content ?? "");
}

// ── Helpers (internal) ────────────────────────────────────────────────

/** Matches kebab-case XML tags injected by the system (e.g. <task-notification>, <system-reminder>). */
const SYSTEM_TAG_RE = /^\s*<[a-z]+-[a-z]+[-a-z]*[\s>]/;

/** Prefixes of Claude Code meta-prompts that aren't real user turns. */
const META_PROMPT_PREFIXES = [
  "Caveat: The messages below",
  "Context: This summary will be shown in a list",
  "[Request interrupted by user",
];

function isSystemText(s: string): boolean {
  const t = s.trimStart();
  if (SYSTEM_TAG_RE.test(t)) return true;
  for (const prefix of META_PROMPT_PREFIXES) {
    if (t.startsWith(prefix)) return true;
  }
  return false;
}

function isConversationalRecord(r: TranscriptRecord): boolean {
  return r.type === "user" || r.type === "assistant";
}

export function isRealUserPrompt(r: TranscriptRecord): boolean {
  if (r.type !== "user") return false;
  if (r.isMeta) return false;
  const content = r.message?.content;
  if (Array.isArray(content)) {
    const types = content.map((b) => b.type);
    if (types.every((t) => t === "tool_result")) return false;
    // Mixed array: reject if every text block is system-injected
    const textBlocks = content.filter((b) => b.type === "text" && b.text);
    if (textBlocks.length > 0 && textBlocks.every((b) => isSystemText(b.text!))) return false;
  }
  if (typeof content === "string") {
    if (isSystemText(content)) return false;
  }
  return true;
}
