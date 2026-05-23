import { describe, it, expect } from "vitest";
import { parseTranscript } from "../../src/services/transcript-parser.js";
import { ParseError } from "../../src/errors.js";

// ── Inline fixtures (Cloudflare Workers pool has no node:fs) ──

const MINIMAL_SESSION = [
  '{"type":"user","timestamp":"2026-03-26T10:00:00Z","sessionId":"sess-minimal","cwd":"/home/dev/project","gitBranch":"main","permissionMode":"default","entrypoint":"direct","version":"1.0.42","message":{"role":"user","content":"Hello"}}',
  '{"type":"assistant","timestamp":"2026-03-26T10:00:05Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":100,"output_tokens":50,"cache_creation_input_tokens":10,"cache_read_input_tokens":5},"stop_reason":"end_turn","content":[{"type":"text","text":"Hi there!"}]}}',
  '{"type":"system","timestamp":"2026-03-26T10:00:06Z","subtype":"turn_duration","durationMs":5000,"message":{"role":"system","content":"Turn duration"}}',
].join("\n");

const THINKING_SESSION = [
  '{"type":"user","timestamp":"2026-03-26T11:00:00Z","sessionId":"sess-thinking","cwd":"/home/dev/think","message":{"role":"user","content":"Solve this"}}',
  '{"type":"assistant","timestamp":"2026-03-26T11:00:10Z","message":{"role":"assistant","model":"claude-opus-4-20250514","usage":{"input_tokens":200,"output_tokens":300,"cache_creation_input_tokens":0,"cache_read_input_tokens":50,"service_tier":"standard"},"stop_reason":"end_turn","content":[{"type":"thinking","thinking":"Let me think..."},{"type":"text","text":"Solution."}]}}',
  '{"type":"system","timestamp":"2026-03-26T11:00:11Z","subtype":"turn_duration","durationMs":10000,"message":{"role":"system","content":"Turn duration"}}',
  '{"type":"user","timestamp":"2026-03-26T11:01:00Z","message":{"role":"user","content":"Use a tool?"}}',
  '{"type":"assistant","timestamp":"2026-03-26T11:01:15Z","message":{"role":"assistant","model":"claude-opus-4-20250514","usage":{"input_tokens":150,"output_tokens":100,"cache_creation_input_tokens":20,"cache_read_input_tokens":30,"service_tier":"standard"},"stop_reason":"tool_use","content":[{"type":"thinking","thinking":"Use Read."},{"type":"tool_use","id":"tool-1","name":"Read","input":{"path":"/tmp/file.txt"}}]}}',
  '{"type":"system","timestamp":"2026-03-26T11:01:16Z","subtype":"turn_duration","durationMs":15000,"message":{"role":"system","content":"Turn duration"}}',
].join("\n");

const MULTI_MODEL_SESSION = [
  '{"type":"user","timestamp":"2026-03-26T12:00:00Z","sessionId":"sess-multi","cwd":"/home/dev/multi","gitBranch":"feature","message":{"role":"user","content":"Hello"}}',
  '{"type":"assistant","timestamp":"2026-03-26T12:00:05Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":100,"output_tokens":50},"stop_reason":"end_turn","content":[{"type":"text","text":"Hi"}]}}',
  '{"type":"system","timestamp":"2026-03-26T12:00:06Z","subtype":"turn_duration","durationMs":5000,"message":{"role":"system","content":"Turn duration"}}',
  '{"type":"user","timestamp":"2026-03-26T12:01:00Z","message":{"role":"user","content":"Switch model"}}',
  '{"type":"assistant","timestamp":"2026-03-26T12:01:10Z","message":{"role":"assistant","model":"claude-opus-4-20250514","usage":{"input_tokens":200,"output_tokens":100,"cache_creation_input_tokens":5,"cache_read_input_tokens":10},"stop_reason":"tool_use","content":[{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"ls"}}]}}',
  '{"type":"system","timestamp":"2026-03-26T12:01:11Z","subtype":"turn_duration","durationMs":10000,"message":{"role":"system","content":"Turn duration"}}',
  '{"type":"user","timestamp":"2026-03-26T12:02:00Z","message":{"role":"user","content":"Again"}}',
  '{"type":"assistant","timestamp":"2026-03-26T12:02:05Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":150,"output_tokens":75,"cache_read_input_tokens":20},"stop_reason":"end_turn","content":[{"type":"text","text":"Done"}]}}',
  '{"type":"system","timestamp":"2026-03-26T12:02:06Z","subtype":"turn_duration","durationMs":5000,"message":{"role":"system","content":"Turn duration"}}',
  '{"type":"user","timestamp":"2026-03-26T12:03:00Z","isSidechain":true,"agentId":"agent-sub-1","message":{"role":"user","content":"Subagent task"}}',
  '{"type":"assistant","timestamp":"2026-03-26T12:03:10Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":80,"output_tokens":40},"stop_reason":"end_turn","content":[{"type":"text","text":"Subagent done"}]}}',
  '{"type":"assistant","timestamp":"2026-03-26T12:03:11Z","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","usage":{"input_tokens":0,"output_tokens":0},"stop_reason":null,"content":[]}}',
  '{"type":"progress","timestamp":"2026-03-26T12:03:12Z"}',
  '{"type":"queue-operation","timestamp":"2026-03-26T12:03:13Z"}',
  '{"type":"file-history-snapshot","timestamp":"2026-03-26T12:03:14Z"}',
  '{"type":"summary","timestamp":"2026-03-26T12:03:15Z"}',
  '{"type":"last-prompt","timestamp":"2026-03-26T12:03:16Z"}',
].join("\n");

const MALFORMED = [
  "this is not json at all",
  '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"Valid line"}}',
  "{broken json!!!",
  '{"type":"assistant","timestamp":"2026-03-26T10:00:05Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":50,"output_tokens":25},"stop_reason":"end_turn","content":[{"type":"text","text":"Reply"}]}}',
  "",
  '{"unknown_field": true}',
].join("\n");

describe("parseTranscript", () => {
  describe("minimal session", () => {
    it("returns correct message counts", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.message_count).toBe(2);
      expect(result.user_messages).toBe(1);
      expect(result.assistant_messages).toBe(1);
    });

    it("sums tokens from assistant usage", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.total_input_tokens).toBe(100);
      expect(result.total_output_tokens).toBe(50);
      expect(result.total_cache_creation_tokens).toBe(10);
      expect(result.total_cache_read_tokens).toBe(5);
    });

    it("extracts timestamps", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.timestamp_start).toBe("2026-03-26T10:00:00Z");
      expect(result.timestamp_end).toBe("2026-03-26T10:00:06Z");
    });

    it("extracts metadata from first user record", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.session_id_from_transcript).toBe("sess-minimal");
      expect(result.cwd_from_transcript).toBe("/home/dev/project");
      expect(result.git_branch_from_transcript).toBe("main");
      expect(result.permission_mode_from_transcript).toBe("default");
      expect(result.entrypoint_from_transcript).toBe("direct");
      expect(result.claude_code_version_from_transcript).toBe("1.0.42");
    });

    it("extracts turn count and duration from system records", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.turn_count).toBe(1);
      expect(result.total_duration_ms).toBe(5000);
    });

    it("identifies single model as primary", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.models).toEqual(["claude-sonnet-4-20250514"]);
      expect(result.primary_model).toBe("claude-sonnet-4-20250514");
    });

    it("reports no thinking used", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.thinking_used).toBe(false);
    });

    it("reports transcript byte size", () => {
      const result = parseTranscript(MINIMAL_SESSION);
      expect(result.transcript_bytes).toBe(new TextEncoder().encode(MINIMAL_SESSION).byteLength);
    });
  });

  describe("thinking session", () => {
    it("detects thinking blocks", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.thinking_used).toBe(true);
    });

    it("counts tools from content blocks", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.tool_usage).toEqual({ Read: 1 });
    });

    it("collects unique stop reasons", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.stop_reasons).toContain("end_turn");
      expect(result.stop_reasons).toContain("tool_use");
      expect(result.stop_reasons).toHaveLength(2);
    });

    it("accumulates tokens across multiple assistant messages", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.total_input_tokens).toBe(350);
      expect(result.total_output_tokens).toBe(400);
      expect(result.total_cache_creation_tokens).toBe(20);
      expect(result.total_cache_read_tokens).toBe(80);
    });

    it("accumulates turn durations", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.turn_count).toBe(2);
      expect(result.total_duration_ms).toBe(25000);
    });

    it("extracts service tier from usage", () => {
      const result = parseTranscript(THINKING_SESSION);
      expect(result.service_tier).toBe("standard");
    });
  });

  describe("multi-model session", () => {
    it("tracks unique models", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      expect(result.models).toContain("claude-sonnet-4-20250514");
      expect(result.models).toContain("claude-opus-4-20250514");
    });

    it("primary model is the most used", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      // sonnet: 3 messages (incl. subagent), opus: 1
      expect(result.primary_model).toBe("claude-sonnet-4-20250514");
    });

    it("filters out synthetic error records", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      expect(result.models).not.toContain("<synthetic>");
      // 4 real assistant messages, synthetic filtered
      expect(result.assistant_messages).toBe(4);
    });

    it("silently skips non-extraction record types", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      // 4 user + 4 assistant = 8 counted messages
      expect(result.message_count).toBe(8);
    });

    it("detects subagents via isSidechain and agentId", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      expect(result.subagent_count).toBe(1);
      expect(result.subagent_types).toEqual(["agent-sub-1"]);
    });

    it("counts tool usage across messages", () => {
      const result = parseTranscript(MULTI_MODEL_SESSION);
      expect(result.tool_usage).toEqual({ Bash: 1 });
    });
  });

  describe("malformed input", () => {
    it("skips malformed lines and processes valid ones", () => {
      const result = parseTranscript(MALFORMED);
      expect(result.user_messages).toBe(1);
      expect(result.assistant_messages).toBe(1);
      expect(result.message_count).toBe(2);
    });

    it("throws ParseError when zero valid lines exist", () => {
      expect(() => parseTranscript("not json\nalso not json\n")).toThrow(ParseError);
    });

    it("throws ParseError for empty input", () => {
      expect(() => parseTranscript("")).toThrow(ParseError);
    });

    it("throws ParseError for whitespace-only input", () => {
      expect(() => parseTranscript("   \n  \n  ")).toThrow(ParseError);
    });
  });

  describe("large input", () => {
    it("handles 5+ MB transcript without error", () => {
      const lines: string[] = [];
      const userLine = JSON.stringify({
        type: "user",
        timestamp: "2026-03-26T10:00:00Z",
        sessionId: "sess-large",
        message: { role: "user", content: "x".repeat(500) },
      });
      const assistantLine = JSON.stringify({
        type: "assistant",
        timestamp: "2026-03-26T10:00:01Z",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-20250514",
          usage: { input_tokens: 10, output_tokens: 5 },
          stop_reason: "end_turn",
          content: [{ type: "text", text: "y".repeat(500) }],
        },
      });

      for (let i = 0; i < 4200; i++) {
        lines.push(userLine);
        lines.push(assistantLine);
      }

      const transcript = lines.join("\n");
      expect(transcript.length).toBeGreaterThan(5 * 1024 * 1024);

      const result = parseTranscript(transcript);
      expect(result.user_messages).toBe(4200);
      expect(result.assistant_messages).toBe(4200);
      expect(result.total_input_tokens).toBe(42000);
      expect(result.total_output_tokens).toBe(21000);
    });
  });

  describe("edge cases", () => {
    it("handles assistant record with no content blocks", () => {
      const line = JSON.stringify({
        type: "assistant",
        timestamp: "2026-03-26T10:00:00Z",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-20250514",
          usage: { input_tokens: 10, output_tokens: 5 },
          stop_reason: "end_turn",
          content: [],
        },
      });
      const result = parseTranscript(line);
      expect(result.tool_usage).toEqual({});
      expect(result.thinking_used).toBe(false);
    });

    it("handles user record without optional metadata fields", () => {
      const line = JSON.stringify({
        type: "user",
        timestamp: "2026-03-26T10:00:00Z",
        message: { role: "user", content: "hi" },
      });
      const result = parseTranscript(line);
      expect(result.session_id_from_transcript).toBeNull();
      expect(result.cwd_from_transcript).toBeNull();
    });

    it("handles system record with non-turn_duration subtype", () => {
      const line = JSON.stringify({
        type: "system",
        timestamp: "2026-03-26T10:00:00Z",
        subtype: "init",
        message: { role: "system", content: "initialized" },
      });
      const result = parseTranscript(line);
      expect(result.turn_count).toBe(0);
      expect(result.total_duration_ms).toBe(0);
    });

    it("does not count isSidechain without agentId as subagent", () => {
      const line = JSON.stringify({
        type: "user",
        timestamp: "2026-03-26T10:00:00Z",
        isSidechain: true,
        message: { role: "user", content: "orphan sidechain" },
      });
      const result = parseTranscript(line);
      expect(result.subagent_count).toBe(0);
    });
  });
});
