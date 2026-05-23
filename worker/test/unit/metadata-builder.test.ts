import { describe, it, expect } from "vitest";
import { buildMetadata } from "../../src/services/metadata-builder.js";
import type { HookContext } from "../../src/types/envelope.js";
import type { TranscriptParseResult } from "../../src/services/transcript-parser.js";

const NOW = "2026-03-26T14:00:00.000Z";

function makeHook(overrides?: Partial<HookContext>): HookContext {
  return {
    owner: "testowner",
    session_id: "sess-abc-123",
    project_dir: "/home/dev/my-project",
    cwd: "/home/dev/my-project",
    permission_mode: "default",
    model_at_start: "claude-sonnet-4-20250514",
    claude_code_version: "1.2.0",
    session_end_source: "user_exit",
    git_branch: "main",
    entrypoint: "cli",
    ...overrides,
  };
}

function makeParserResult(overrides?: Partial<TranscriptParseResult>): TranscriptParseResult {
  return {
    timestamp_start: "2026-03-26T10:00:00Z",
    timestamp_end: "2026-03-26T10:05:00Z",
    session_id_from_transcript: "sess-abc-123",
    cwd_from_transcript: "/home/dev/my-project",
    git_branch_from_transcript: "main",
    entrypoint_from_transcript: "cli",
    permission_mode_from_transcript: "default",
    claude_code_version_from_transcript: "1.2.0",
    models: ["claude-sonnet-4-20250514"],
    primary_model: "claude-sonnet-4-20250514",
    thinking_used: false,
    service_tier: "standard",
    total_input_tokens: 500,
    total_output_tokens: 200,
    total_cache_creation_tokens: 50,
    total_cache_read_tokens: 100,
    message_count: 4,
    user_messages: 2,
    assistant_messages: 2,
    turn_count: 2,
    total_duration_ms: 10000,
    tool_usage: { Bash: 3, Read: 1 },
    subagent_count: 0,
    subagent_types: [],
    stop_reasons: ["end_turn", "tool_use"],
    transcript_bytes: 4096,
    ...overrides,
  };
}

describe("buildMetadata", () => {
  it("produces complete SessionMetadata with all fields", () => {
    const meta = buildMetadata(makeHook(), makeParserResult(), NOW);

    expect(meta.owner).toBe("testowner");
    expect(meta.session_id).toBe("sess-abc-123");
    expect(meta.project).toBe("my-project");
    expect(meta.r2_key_prefix).toMatch(/^testowner\/my-project\/\d{8}T\d{6}Z_sess-abc-123\/$/);
    expect(meta.timestamp_start).toBe("2026-03-26T10:00:00Z");
    expect(meta.timestamp_end).toBe("2026-03-26T10:05:00Z");
    expect(meta.ingested_at).toBe(NOW);
    expect(meta.cwd).toBe("/home/dev/my-project");
    expect(meta.git_branch).toBe("main");
    expect(meta.entrypoint).toBe("cli");
    expect(meta.permission_mode).toBe("default");
    expect(meta.session_end_source).toBe("user_exit");
    expect(meta.claude_code_version).toBe("1.2.0");
    expect(meta.models).toContain("claude-sonnet-4-20250514");
    expect(meta.primary_model).toBe("claude-sonnet-4-20250514");
    expect(meta.thinking_used).toBe(false);
    expect(meta.service_tier).toBe("standard");
    expect(meta.total_input_tokens).toBe(500);
    expect(meta.total_output_tokens).toBe(200);
    expect(meta.total_cache_creation_tokens).toBe(50);
    expect(meta.total_cache_read_tokens).toBe(100);
    expect(meta.message_count).toBe(4);
    expect(meta.user_messages).toBe(2);
    expect(meta.assistant_messages).toBe(2);
    expect(meta.turn_count).toBe(2);
    expect(meta.total_duration_ms).toBe(10000);
    expect(meta.tool_usage).toEqual({ Bash: 3, Read: 1 });
    expect(meta.subagent_count).toBe(0);
    expect(meta.subagent_types).toBeNull();
    expect(meta.stop_reasons).toEqual(["end_turn", "tool_use"]);
    expect(meta.transcript_bytes).toBe(4096);
  });

  it("includes model_at_start in models array even if parser did not see it", () => {
    const hook = makeHook({ model_at_start: "claude-opus-4-20250514" });
    const parser = makeParserResult({
      models: ["claude-sonnet-4-20250514"],
      primary_model: "claude-sonnet-4-20250514",
    });

    const meta = buildMetadata(hook, parser, NOW);
    expect(meta.models).toContain("claude-opus-4-20250514");
    expect(meta.models).toContain("claude-sonnet-4-20250514");
    // Primary model comes from parser, not hook
    expect(meta.primary_model).toBe("claude-sonnet-4-20250514");
  });

  it("deduplicates model_at_start when parser already has it", () => {
    const hook = makeHook({ model_at_start: "claude-sonnet-4-20250514" });
    const parser = makeParserResult({
      models: ["claude-sonnet-4-20250514"],
    });

    const meta = buildMetadata(hook, parser, NOW);
    expect(meta.models.filter((m) => m === "claude-sonnet-4-20250514")).toHaveLength(1);
  });

  it("prefers hook values over parser values for overlapping fields", () => {
    const hook = makeHook({
      git_branch: "hook-branch",
      entrypoint: "hook-entry",
      claude_code_version: "2.0.0",
    });
    const parser = makeParserResult({
      git_branch_from_transcript: "parser-branch",
      entrypoint_from_transcript: "parser-entry",
      claude_code_version_from_transcript: "1.0.0",
    });

    const meta = buildMetadata(hook, parser, NOW);
    expect(meta.git_branch).toBe("hook-branch");
    expect(meta.entrypoint).toBe("hook-entry");
    expect(meta.claude_code_version).toBe("2.0.0");
  });

  it("falls back to parser values when hook fields are undefined", () => {
    const hook = makeHook({
      git_branch: undefined,
      entrypoint: undefined,
    });
    const parser = makeParserResult({
      git_branch_from_transcript: "parser-branch",
      entrypoint_from_transcript: "parser-entry",
    });

    const meta = buildMetadata(hook, parser, NOW);
    expect(meta.git_branch).toBe("parser-branch");
    expect(meta.entrypoint).toBe("parser-entry");
  });

  it("sets ingested_at to current time when now is not provided", () => {
    const before = new Date().toISOString();
    const meta = buildMetadata(makeHook(), makeParserResult());
    const after = new Date().toISOString();

    expect(meta.ingested_at >= before).toBe(true);
    expect(meta.ingested_at <= after).toBe(true);
  });

  it("computes R2 key prefix using r2-key utilities", () => {
    const hook = makeHook({
      project_dir: "/home/dev/My Cool Project",
      session_id: "sess-xyz",
    });
    const parser = makeParserResult({
      timestamp_start: "2026-01-15T08:30:00Z",
    });

    const meta = buildMetadata(hook, parser, NOW);
    expect(meta.r2_key_prefix).toBe("testowner/my-cool-project/20260115T083000Z_sess-xyz/");
    expect(meta.project).toBe("my-cool-project");
  });

  it("falls back to cwd for project when project_dir produces empty name", () => {
    const hook = makeHook({ project_dir: "/" });
    const meta = buildMetadata(hook, makeParserResult(), NOW);
    expect(meta.project).toBe("my-project");
  });

  it("uses 'unknown' when both project_dir and cwd are empty", () => {
    const hook = makeHook({ project_dir: "/", cwd: "/" });
    const meta = buildMetadata(hook, makeParserResult(), NOW);
    expect(meta.project).toBe("unknown");
  });

  it("falls back primary_model to model_at_start when parser has none", () => {
    const parser = makeParserResult({
      models: [],
      primary_model: null,
    });
    const meta = buildMetadata(makeHook(), parser, NOW);
    expect(meta.primary_model).toBe("claude-sonnet-4-20250514");
  });

  it("uses ingested_at as timestamp fallback when parser has none", () => {
    const parser = makeParserResult({
      timestamp_start: null,
      timestamp_end: null,
    });
    const meta = buildMetadata(makeHook(), parser, NOW);
    expect(meta.timestamp_start).toBe(NOW);
    expect(meta.timestamp_end).toBe(NOW);
  });

  it("passes through subagent info when present", () => {
    const parser = makeParserResult({
      subagent_count: 2,
      subagent_types: ["agent-a", "agent-b"],
    });
    const meta = buildMetadata(makeHook(), parser, NOW);
    expect(meta.subagent_count).toBe(2);
    expect(meta.subagent_types).toEqual(["agent-a", "agent-b"]);
  });

  it("sets subagent_types to null when empty", () => {
    const parser = makeParserResult({
      subagent_count: 0,
      subagent_types: [],
    });
    const meta = buildMetadata(makeHook(), parser, NOW);
    expect(meta.subagent_types).toBeNull();
  });

  it("sets stop_reasons to null when empty", () => {
    const parser = makeParserResult({ stop_reasons: [] });
    const meta = buildMetadata(makeHook(), parser, NOW);
    expect(meta.stop_reasons).toBeNull();
  });
});
