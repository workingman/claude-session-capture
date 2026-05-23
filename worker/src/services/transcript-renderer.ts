import type { SessionMetadata } from "../types/metadata.js";
import {
  parseRecords,
  groupIntoTurns,
  extractTextContent,
  extractToolResultContent,
  type ContentBlock,
  type TranscriptRecord,
  type ToolCall,
  type Turn,
} from "./turn-grouper.js";

/**
 * Turn-based transcript renderer.
 *
 * Groups JSONL events into conversational turns:
 *   Prompt   → the user's actual text
 *   Work     → tool calls, results, intermediate commentary, thinking
 *   Response → assistant's final text (stop_reason=end_turn)
 */

// ── Public API ─────────────────────────────────────────────────────────

export function renderTranscript(transcript: string, metadata: SessionMetadata): string {
  const records = parseRecords(transcript);
  const turns = groupIntoTurns(records);

  const header = renderHeader(metadata);
  const body = turns.map(renderTurn).join("\n");

  return header + body;
}

// ── Markdown rendering ─────────────────────────────────────────────────

function renderHeader(metadata: SessionMetadata): string {
  const out: string[] = [];

  out.push(`# Session: ${metadata.session_id}`);
  out.push("");
  out.push(`- **Project:** ${metadata.project}`);
  out.push(`- **Model:** ${metadata.primary_model ?? "unknown"}`);
  if (metadata.git_branch) out.push(`- **Branch:** ${metadata.git_branch}`);
  out.push(`- **Start:** ${metadata.timestamp_start ?? "unknown"}`);
  out.push(`- **End:** ${metadata.timestamp_end ?? "unknown"}`);
  out.push(
    `- **Messages:** ${metadata.user_messages} user / ${metadata.assistant_messages} assistant`,
  );
  if (metadata.total_input_tokens + metadata.total_output_tokens > 0) {
    out.push(
      `- **Tokens:** ${metadata.total_input_tokens.toLocaleString()} in / ${metadata.total_output_tokens.toLocaleString()} out`,
    );
  }
  out.push("");

  return out.join("\n");
}

function formatTime(ts?: string): string {
  if (!ts) return "";
  try {
    const d = new Date(ts);
    return d.toISOString().slice(11, 19) + "Z";
  } catch {
    return ts;
  }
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

  // Work section
  const hasWork =
    turn.thinking.length > 0 || turn.toolCalls.length > 0 || turn.intermediateText.length > 0;
  if (hasWork) {
    out.push("### Work");
    out.push("");

    for (const text of turn.intermediateText) {
      out.push(`> ${text.split("\n").join("\n> ")}`);
      out.push("");
    }

    for (const thinking of turn.thinking) {
      out.push("#### Thinking");
      out.push("");
      const truncated =
        thinking.length > 2000 ? thinking.slice(0, 2000) + "\n... (truncated)" : thinking;
      out.push(truncated);
      out.push("");
    }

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

function renderToolCallSummary(tc: ToolCall): string {
  const keyParam = getKeyParam(tc);
  return keyParam ? `**${tc.name}** \`${keyParam}\`` : `**${tc.name}**`;
}

const KEY_FIELDS: Record<string, string[]> = {
  Read: ["file_path"],
  Write: ["file_path"],
  Edit: ["file_path"],
  Glob: ["pattern"],
  Grep: ["pattern", "path"],
  Bash: ["command"],
  Agent: ["description"],
};

function getKeyParam(tc: ToolCall): string {
  const input = tc.input;
  const preferred = KEY_FIELDS[tc.name];
  if (preferred) {
    for (const f of preferred) {
      if (typeof input[f] === "string") {
        const val = input[f] as string;
        return val.length > 120 ? val.slice(0, 117) + "..." : val;
      }
    }
  }
  for (const v of Object.values(input)) {
    if (typeof v === "string") {
      return v.length > 120 ? v.slice(0, 117) + "..." : v;
    }
  }
  return "";
}

/**
 * Return a backtick fence that won't collide with content.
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

  if (Object.keys(tc.input).length > 0) {
    lines.push("**Input:**");
    for (const [key, value] of Object.entries(tc.input)) {
      const valStr = typeof value === "string" ? value : JSON.stringify(value);
      const needsCodeFence = valStr.length > 200 || valStr.includes("\n") || valStr.includes("`");
      if (needsCodeFence) {
        const truncated =
          valStr.length > 2000 ? valStr.slice(0, 2000) + "\n... (truncated)" : valStr;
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

  if (tc.result !== undefined && tc.result.trim().length > 0) {
    lines.push("");
    const label = tc.isError ? "Result (error):" : "Result:";
    const result =
      tc.result.length > 3000 ? tc.result.slice(0, 3000) + "\n... (truncated)" : tc.result;
    const fence = safeFence(result);
    lines.push(`**${label}**`);
    lines.push(fence);
    lines.push(result);
    lines.push(fence);
  }

  return lines.join("\n");
}
