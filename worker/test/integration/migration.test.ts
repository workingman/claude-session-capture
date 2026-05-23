import { describe, it, expect, beforeAll } from "vitest";
import { env } from "cloudflare:test";
import migrationSQL from "../../migrations/0001_initial.sql?raw";
import migration002SQL from "../../migrations/0002_add_owner.sql?raw";

describe("D1 migration: 0001_initial.sql + 0002_add_owner.sql", () => {
  beforeAll(async () => {
    // Apply all migrations — split on semicolons and execute each statement
    const allSQL = migrationSQL + "\n" + migration002SQL;
    const statements = allSQL
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }
  });

  it("creates the sessions table", async () => {
    const result = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'",
    ).first<{ name: string }>();
    expect(result).not.toBeNull();
    expect(result!.name).toBe("sessions");
  });

  it("has all 31 columns", async () => {
    const result = await env.DB.prepare("PRAGMA table_info(sessions)").all();
    const columns = result.results.map((r: any) => r.name as string);
    const expected = [
      "session_id",
      "project",
      "r2_key_prefix",
      "timestamp_start",
      "timestamp_end",
      "ingested_at",
      "cwd",
      "git_branch",
      "entrypoint",
      "permission_mode",
      "session_end_source",
      "claude_code_version",
      "models",
      "primary_model",
      "thinking_used",
      "service_tier",
      "total_input_tokens",
      "total_output_tokens",
      "total_cache_creation_tokens",
      "total_cache_read_tokens",
      "message_count",
      "user_messages",
      "assistant_messages",
      "turn_count",
      "total_duration_ms",
      "tool_usage",
      "subagent_count",
      "subagent_types",
      "stop_reasons",
      "transcript_bytes",
      "owner",
    ];
    expect(columns).toEqual(expected);
  });

  it("has session_id as PRIMARY KEY", async () => {
    const result = await env.DB.prepare("PRAGMA table_info(sessions)").all();
    const pkColumn = result.results.find((r: any) => r.pk === 1) as any;
    expect(pkColumn).toBeDefined();
    expect(pkColumn.name).toBe("session_id");
  });

  it("creates all 5 indexes", async () => {
    const result = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_sessions_%'",
    ).all();
    const indexNames = result.results.map((r: any) => r.name as string).sort();
    expect(indexNames).toEqual([
      "idx_sessions_model",
      "idx_sessions_owner",
      "idx_sessions_project",
      "idx_sessions_thinking",
      "idx_sessions_timestamp",
    ]);
  });

  it("supports INSERT OR IGNORE on duplicate session_id", async () => {
    const insertSQL = `INSERT OR IGNORE INTO sessions (
      session_id, project, r2_key_prefix, timestamp_start, timestamp_end,
      ingested_at, models, primary_model, tool_usage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    const params = [
      "test-session-1",
      "test-project",
      "test-project/20260326T140000Z_test-session-1/",
      "2026-03-26T14:00:00Z",
      "2026-03-26T15:00:00Z",
      "2026-03-26T15:01:00Z",
      '["claude-opus-4"]',
      "claude-opus-4",
      '{"Read":1}',
    ];

    // First insert should succeed
    const first = await env.DB.prepare(insertSQL)
      .bind(...params)
      .run();
    expect(first.success).toBe(true);

    // Second insert with same session_id should be ignored (no error)
    const second = await env.DB.prepare(insertSQL)
      .bind(...params)
      .run();
    expect(second.success).toBe(true);

    // Verify only one row
    const count = await env.DB.prepare("SELECT COUNT(*) as cnt FROM sessions WHERE session_id = ?")
      .bind("test-session-1")
      .first<{ cnt: number }>();
    expect(count!.cnt).toBe(1);
  });

  it("enforces NOT NULL constraints on required columns", async () => {
    try {
      await env.DB.prepare("INSERT INTO sessions (session_id) VALUES (?)")
        .bind("test-null-check")
        .run();
      expect.unreachable("Should have thrown NOT NULL constraint error");
    } catch (e: any) {
      expect(e.message).toContain("NOT NULL");
    }
  });
});
