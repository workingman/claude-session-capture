#!/usr/bin/env npx tsx
/**
 * Standalone turn-based transcript renderer.
 *
 * Usage:  npx tsx tools/render-session.ts <path-to-session.jsonl>
 *
 * Groups JSONL events into conversational turns:
 *   Prompt  → the user's actual text
 *   Work    → tool calls & results (collapsed <details>)
 *   Response → assistant's final text (stop_reason=end_turn)
 */

import { readFileSync } from "fs";

// ── Types ──────────────────────────────────────────────────────────────

interface ContentBlock {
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

interface Record_ {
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

interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  result?: string;
  isError?: boolean;
}

interface Turn {
  index: number;
  timestamp?: string;
  prompt: string;
  thinking: string[];
  toolCalls: ToolCall[];
  intermediateText: string[];
  response: string;
}

// ── Parsing ────────────────────────────────────────────────────────────

function parseRecords(jsonl: string): Record_[] {
  const records: Record_[] = [];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as Record_);
    } catch {
      // skip malformed lines
    }
  }
  return records;
}

function isConversationalRecord(r: Record_): boolean {
  return r.type === "user" || r.type === "assistant";
}

/** Matches kebab-case XML tags injected by the system (e.g. <task-notification>, <system-reminder>). */
const SYSTEM_TAG_RE = /^\s*<[a-z]+-[a-z]+[-a-z]*[\s>]/;

function isSystemText(s: string): boolean {
  return SYSTEM_TAG_RE.test(s) || s.startsWith("Caveat: The messages below");
}

function isRealUserPrompt(r: Record_): boolean {
  if (r.type !== "user") return false;
  if (r.isMeta) return false;
  const content = r.message?.content;
  if (Array.isArray(content)) {
    const types = content.map((b) => b.type);
    if (types.every((t) => t === "tool_result")) return false;
    const textBlocks = content.filter((b: ContentBlock) => b.type === "text" && b.text);
    if (textBlocks.length > 0 && textBlocks.every((b: ContentBlock) => isSystemText(b.text!))) return false;
  }
  if (typeof content === "string") {
    if (isSystemText(content)) return false;
  }
  return true;
}

// ── Turn grouping ──────────────────────────────────────────────────────

function groupIntoTurns(records: Record_[]): Turn[] {
  const conversational = records.filter(isConversationalRecord);
  const turns: Turn[] = [];
  let current: Turn | null = null;
  // Track pending tool_use IDs to match with results
  let pendingToolCalls: Map<string, ToolCall> = new Map();

  for (const rec of conversational) {
    if (rec.isApiErrorMessage) continue;

    if (isRealUserPrompt(rec)) {
      // Flush previous turn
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
      const blocks = Array.isArray(rec.message?.content)
        ? rec.message!.content
        : [];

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
            // Intermediate text before/between tool calls — part of work
            current.intermediateText.push(block.text);
          }
        }
      }
    }

    // tool_result from user records
    if (rec.type === "user" && Array.isArray(rec.message?.content)) {
      for (const block of rec.message!.content as ContentBlock[]) {
        if (block.type === "tool_result") {
          const tc = block.tool_use_id
            ? pendingToolCalls.get(block.tool_use_id)
            : undefined;
          const resultText = extractToolResultContent(block);
          if (tc) {
            tc.result = resultText;
            tc.isError = block.is_error ?? false;
          }
        }
      }
    }
  }

  // Flush last turn
  if (current) turns.push(current);

  return turns;
}

// ── Content extraction ─────────────────────────────────────────────────

function extractTextContent(content: string | ContentBlock[] | undefined): string {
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

function extractToolResultContent(block: ContentBlock): string {
  if (typeof block.content === "string") return block.content;
  if (Array.isArray(block.content)) {
    return block.content
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text!)
      .join("\n");
  }
  return JSON.stringify(block.content ?? "");
}

// ── Markdown rendering ─────────────────────────────────────────────────

function formatTime(ts?: string): string {
  if (!ts) return "";
  try {
    const d = new Date(ts);
    return d.toISOString().slice(11, 19) + "Z";
  } catch {
    return ts;
  }
}

function renderToolCallSummary(tc: ToolCall): string {
  const name = tc.name;
  // Pick the most informative parameter for the one-liner
  const keyParam = getKeyParam(tc);
  return keyParam ? `**${name}** \`${keyParam}\`` : `**${name}**`;
}

function getKeyParam(tc: ToolCall): string {
  const input = tc.input;
  // Common tool key params
  const keyFields: Record<string, string[]> = {
    Read: ["file_path"],
    Write: ["file_path"],
    Edit: ["file_path"],
    Glob: ["pattern"],
    Grep: ["pattern", "path"],
    Bash: ["command"],
    Agent: ["description"],
  };
  const preferred = keyFields[tc.name];
  if (preferred) {
    for (const f of preferred) {
      if (typeof input[f] === "string") {
        const val = input[f] as string;
        return val.length > 120 ? val.slice(0, 117) + "..." : val;
      }
    }
  }
  // Fallback: first string value
  for (const v of Object.values(input)) {
    if (typeof v === "string") {
      return v.length > 120 ? v.slice(0, 117) + "..." : v;
    }
  }
  return "";
}

/**
 * Return a backtick fence that won't collide with content.
 * If the text contains ```, we use ````, if it contains ````, we use `````, etc.
 */
function safeFence(content: string): string {
  let fence = "```";
  while (content.includes(fence)) {
    fence += "`";
  }
  return fence;
}

function renderToolCallDetail(tc: ToolCall): string {
  const lines: string[] = [];
  const keyParam = getKeyParam(tc);
  const heading = keyParam ? `${tc.name} — \`${keyParam}\`` : tc.name;
  lines.push(`#### ${heading}`);

  // Input params
  if (Object.keys(tc.input).length > 0) {
    lines.push("**Input:**");
    for (const [key, value] of Object.entries(tc.input)) {
      const valStr =
        typeof value === "string" ? value : JSON.stringify(value);
      const needsCodeFence = valStr.length > 200 || valStr.includes("\n") || valStr.includes("`");
      if (needsCodeFence) {
        const truncated = valStr.length > 2000
          ? valStr.slice(0, 2000) + "\n... (truncated)"
          : valStr;
        const fence = safeFence(truncated);
        lines.push(`- \`${key}\`:`);
        lines.push(fence);
        lines.push(truncated);
        lines.push(fence);
      } else {
        lines.push(`- \`${key}\`: \`${valStr}\``);
      }
    }
  }

  // Result — blank line to separate from input list
  if (tc.result !== undefined && tc.result.trim().length > 0) {
    lines.push("");
    const label = tc.isError ? "Result (error):" : "Result:";
    const result = tc.result.length > 3000
      ? tc.result.slice(0, 3000) + "\n... (truncated)"
      : tc.result;
    const fence = safeFence(result);
    lines.push(`**${label}**`);
    lines.push(fence);
    lines.push(result);
    lines.push(fence);
  }

  return lines.join("\n");
}

function renderTurn(turn: Turn): string {
  const out: string[] = [];
  const time = formatTime(turn.timestamp);
  const timeStr = time ? ` [${time}]` : "";

  out.push(`---`);
  out.push(`## Turn ${turn.index}${timeStr}`);
  out.push("");

  // Prompt
  out.push("### Prompt");
  out.push("");
  out.push(turn.prompt);
  out.push("");

  // Work section (thinking + tool calls) — collapsed if present
  const hasWork = turn.thinking.length > 0 || turn.toolCalls.length > 0 || turn.intermediateText.length > 0;
  if (hasWork) {
    out.push("### Work");
    out.push("");

    // Intermediate text (assistant commentary before/between tool calls)
    for (const text of turn.intermediateText) {
      out.push(`> ${text.split("\n").join("\n> ")}`);
      out.push("");
    }

    // Thinking blocks
    for (const thinking of turn.thinking) {
      out.push("#### Thinking");
      out.push("");
      const truncated = thinking.length > 2000
        ? thinking.slice(0, 2000) + "\n... (truncated)"
        : thinking;
      out.push(truncated);
      out.push("");
    }

    // Tool call details
    if (turn.toolCalls.length > 0) {
      for (const tc of turn.toolCalls) {
        out.push(renderToolCallDetail(tc));
        out.push("");
      }
    }
  }

  // Response
  if (turn.response) {
    out.push("### Response");
    out.push("");
    out.push(turn.response);
    out.push("");
  }

  return out.join("\n");
}

function renderHeader(records: Record_[], filePath: string): string {
  const out: string[] = [];

  // Extract metadata from first user record
  const firstUser = records.find(
    (r) => r.type === "user" && !r.isMeta
  );
  const firstAssistant = records.find((r) => r.type === "assistant");
  const lastRecord = [...records]
    .reverse()
    .find((r) => r.timestamp);

  out.push(`# Session Transcript`);
  out.push("");
  if (firstAssistant?.message?.model) {
    out.push(`- **Model:** ${firstAssistant.message.model}`);
  }
  if (firstUser?.timestamp) {
    out.push(`- **Started:** ${firstUser.timestamp}`);
  }
  if (lastRecord?.timestamp) {
    out.push(`- **Ended:** ${lastRecord.timestamp}`);
  }

  // Count totals
  const userMsgs = records.filter((r) => isRealUserPrompt(r)).length;
  const assistantMsgs = records.filter(
    (r) => r.type === "assistant" && !r.isApiErrorMessage
  ).length;
  out.push(`- **Messages:** ${userMsgs} user / ${assistantMsgs} assistant`);

  // Token totals
  let inTok = 0, outTok = 0;
  for (const r of records) {
    if (r.type === "assistant" && r.message?.usage) {
      inTok += r.message.usage.input_tokens;
      outTok += r.message.usage.output_tokens;
    }
  }
  if (inTok + outTok > 0) {
    out.push(
      `- **Tokens:** ${inTok.toLocaleString()} in / ${outTok.toLocaleString()} out`
    );
  }
  out.push("");

  return out.join("\n");
}

// ── Main ───────────────────────────────────────────────────────────────

function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: npx tsx tools/render-session.ts <session.jsonl>");
    process.exit(1);
  }

  const jsonl = readFileSync(filePath, "utf-8");
  const records = parseRecords(jsonl);
  const turns = groupIntoTurns(records);

  const header = renderHeader(records, filePath);
  const body = turns.map(renderTurn).join("\n");

  console.log(header + body);
}

main();
