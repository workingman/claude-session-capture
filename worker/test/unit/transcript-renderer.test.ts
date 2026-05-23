import { describe, it, expect } from "vitest";
import { renderTranscript } from "../../src/services/transcript-renderer.js";
import type { SessionMetadata } from "../../src/types/metadata.js";
import minimalSession from "../fixtures/minimal-session.jsonl?raw";
import thinkingSession from "../fixtures/thinking-session.jsonl?raw";

const baseMetadata: SessionMetadata = {
  session_id: "sess-test",
  owner: "testowner",
  project: "test-project",
  r2_key_prefix: "testowner/test-project/20260326T100000Z_sess-test/",
  timestamp_start: "2026-03-26T10:00:00Z",
  timestamp_end: "2026-03-26T10:00:06Z",
  ingested_at: "2026-03-26T10:01:00Z",
  cwd: "/home/dev/project",
  git_branch: "main",
  entrypoint: "direct",
  permission_mode: "default",
  session_end_source: "user",
  claude_code_version: "1.0.42",
  models: ["claude-sonnet-4-20250514"],
  primary_model: "claude-sonnet-4-20250514",
  thinking_used: false,
  service_tier: null,
  total_input_tokens: 100,
  total_output_tokens: 50,
  total_cache_creation_tokens: 10,
  total_cache_read_tokens: 5,
  message_count: 2,
  user_messages: 1,
  assistant_messages: 1,
  turn_count: 1,
  total_duration_ms: 5000,
  tool_usage: {},
  subagent_count: 0,
  subagent_types: null,
  stop_reasons: ["end_turn"],
  transcript_bytes: 500,
};

describe("Transcript renderer", () => {
  it("renders a header with session metadata", () => {
    const md = renderTranscript(minimalSession, baseMetadata);
    expect(md).toContain("# Session: sess-test");
    expect(md).toContain("**Project:** test-project");
    expect(md).toContain("**Branch:** main");
    expect(md).toContain("**Model:** claude-sonnet-4-20250514");
  });

  it("renders user messages as turn prompts", () => {
    const md = renderTranscript(minimalSession, baseMetadata);
    expect(md).toContain("## Turn 1");
    expect(md).toContain("### Prompt");
    expect(md).toContain("Hello");
  });

  it("renders assistant text as turn response", () => {
    const md = renderTranscript(minimalSession, baseMetadata);
    expect(md).toContain("### Response");
    expect(md).toContain("Hi there!");
  });

  it("includes UTC timestamps in turn headers", () => {
    const md = renderTranscript(minimalSession, baseMetadata);
    expect(md).toContain("## Turn 1 [10:00:00Z]");
  });

  it("renders tool use in work section with summary", () => {
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"read file"}}',
      '{"type":"assistant","timestamp":"2026-03-26T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu1","name":"Read","input":{"file_path":"/tmp/test.txt"}}]}}',
      '{"type":"user","timestamp":"2026-03-26T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"file contents here"}]}}',
      '{"type":"assistant","timestamp":"2026-03-26T10:00:03Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"end_turn","content":[{"type":"text","text":"Done reading."}]}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("### Work");
    expect(md).toContain("#### Read — `/tmp/test.txt`");
    expect(md).toContain("`file_path`: `/tmp/test.txt`");
    expect(md).toContain("file contents here");
  });

  it("renders tool result with error label", () => {
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"do thing"}}',
      '{"type":"assistant","timestamp":"2026-03-26T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"fail"}}]}}',
      '{"type":"user","timestamp":"2026-03-26T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","is_error":true,"content":"not found"}]}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("**Result (error):**");
    expect(md).toContain("not found");
  });

  it("skips meta messages", () => {
    const transcript = [
      '{"type":"user","isMeta":true,"timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"system setup stuff"}}',
      '{"type":"user","timestamp":"2026-03-26T10:00:01Z","message":{"role":"user","content":"real message"}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).not.toContain("system setup stuff");
    expect(md).toContain("real message");
  });

  it("skips command messages", () => {
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"<command-name>/help</command-name>"}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).not.toContain("command-name");
  });

  it("skips synthetic API error messages", () => {
    const transcript = [
      '{"type":"assistant","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","usage":{"input_tokens":0,"output_tokens":0},"stop_reason":null,"content":[{"type":"text","text":"API error"}]}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).not.toContain("API error");
  });

  it("renders thinking blocks under work section", () => {
    const md = renderTranscript(thinkingSession, {
      ...baseMetadata,
      thinking_used: true,
    });
    expect(md).toContain("#### Thinking");
    expect(md).toContain("Let me think about this...");
  });

  it("handles empty transcript gracefully", () => {
    const md = renderTranscript("", baseMetadata);
    expect(md).toContain("# Session: sess-test");
  });

  it("handles malformed JSON lines gracefully", () => {
    const transcript =
      'not json\n{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"hello"}}';
    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("hello");
  });

  it("truncates long tool results", () => {
    const longContent = "x".repeat(4000);
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"do thing"}}',
      `{"type":"assistant","timestamp":"2026-03-26T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"cat big"}}]}}`,
      `{"type":"user","timestamp":"2026-03-26T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"${longContent}"}]}}`,
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("... (truncated)");
    expect(md.length).toBeLessThan(longContent.length);
  });

  it("renders intermediate assistant text as blockquotes in work", () => {
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"check the logs"}}',
      '{"type":"assistant","timestamp":"2026-03-26T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"tool_use","content":[{"type":"text","text":"Let me look at that."},{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"cat /var/log/app.log"}}]}}',
      '{"type":"user","timestamp":"2026-03-26T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"log output"}]}}',
      '{"type":"assistant","timestamp":"2026-03-26T10:00:03Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"end_turn","content":[{"type":"text","text":"Everything looks fine."}]}}',
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("> Let me look at that.");
    expect(md).toContain("### Response");
    expect(md).toContain("Everything looks fine.");
  });

  it("uses safe fences when content contains backticks", () => {
    const contentWithFence = "some ```code``` here";
    const transcript = [
      '{"type":"user","timestamp":"2026-03-26T10:00:00Z","message":{"role":"user","content":"do thing"}}',
      `{"type":"assistant","timestamp":"2026-03-26T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-4-20250514","usage":{"input_tokens":10,"output_tokens":20},"stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"echo test"}}]}}`,
      `{"type":"user","timestamp":"2026-03-26T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"${contentWithFence}"}]}}`,
    ].join("\n");

    const md = renderTranscript(transcript, baseMetadata);
    expect(md).toContain("````");
    expect(md).toContain(contentWithFence);
  });

  it("groups multiple turns correctly", () => {
    const md = renderTranscript(thinkingSession, {
      ...baseMetadata,
      thinking_used: true,
    });
    expect(md).toContain("## Turn 1");
    expect(md).toContain("## Turn 2");
    expect(md).toContain("Solve this problem");
    expect(md).toContain("Can you use a tool?");
  });
});
