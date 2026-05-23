import { describe, it, expect, vi } from "vitest";
import { insertSession } from "../../src/services/d1-store.js";
import { StorageError } from "../../src/errors.js";
import type { SessionMetadata } from "../../src/types/metadata.js";

const sampleMetadata: SessionMetadata = {
  session_id: "sess-123",
  owner: "testowner",
  project: "test-project",
  r2_key_prefix: "test-project/20260326T100000Z_sess-123/",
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
  thinking_used: true,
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
  tool_usage: { Read: 3, Write: 1 },
  subagent_count: 0,
  subagent_types: null,
  stop_reasons: ["end_turn"],
  transcript_bytes: 500,
};

function makeMockDb() {
  const runFn = vi.fn().mockResolvedValue({ success: true });
  const bindFn = vi.fn().mockReturnValue({ run: runFn });
  const prepareFn = vi.fn().mockReturnValue({ bind: bindFn });
  return {
    prepare: prepareFn,
    _bind: bindFn,
    _run: runFn,
  };
}

describe("D1 store", () => {
  it("executes INSERT OR IGNORE with correct SQL", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    expect(db.prepare).toHaveBeenCalledTimes(1);
    const sql = db.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("INSERT OR IGNORE INTO sessions");
    expect(sql).toContain("session_id");
    expect(sql).toContain("transcript_bytes");
  });

  it("binds 30 parameters", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    expect(bindArgs).toHaveLength(31);
  });

  it("serializes models as JSON array", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    // models is the 14th parameter (index 13)
    expect(bindArgs[13]).toBe(JSON.stringify(["claude-sonnet-4-20250514"]));
  });

  it("serializes tool_usage as JSON object", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    // tool_usage is the 27th parameter (index 26)
    expect(bindArgs[26]).toBe(JSON.stringify({ Read: 3, Write: 1 }));
  });

  it("maps thinking_used true to 1", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    // thinking_used is the 16th parameter (index 15)
    expect(bindArgs[15]).toBe(1);
  });

  it("maps thinking_used false to 0", async () => {
    const db = makeMockDb();
    const meta = { ...sampleMetadata, thinking_used: false };
    await insertSession(db as unknown as D1Database, meta);
    const bindArgs = db._bind.mock.calls[0];
    expect(bindArgs[15]).toBe(0);
  });

  it("serializes stop_reasons as JSON when present", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    // stop_reasons is index 29
    expect(bindArgs[29]).toBe(JSON.stringify(["end_turn"]));
  });

  it("passes null for subagent_types when null", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    const bindArgs = db._bind.mock.calls[0];
    // subagent_types is index 28
    expect(bindArgs[28]).toBeNull();
  });

  it("serializes subagent_types as JSON when present", async () => {
    const db = makeMockDb();
    const meta = { ...sampleMetadata, subagent_types: ["agent-1"] };
    await insertSession(db as unknown as D1Database, meta);
    const bindArgs = db._bind.mock.calls[0];
    expect(bindArgs[28]).toBe(JSON.stringify(["agent-1"]));
  });

  it("throws StorageError on D1 failure", async () => {
    const db = makeMockDb();
    const originalError = new Error("D1 connection lost");
    db._run.mockRejectedValue(originalError);

    await expect(insertSession(db as unknown as D1Database, sampleMetadata)).rejects.toThrow(
      StorageError,
    );
  });

  it("preserves original error as cause", async () => {
    const db = makeMockDb();
    const originalError = new Error("D1 connection lost");
    db._run.mockRejectedValue(originalError);

    try {
      await insertSession(db as unknown as D1Database, sampleMetadata);
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(StorageError);
      expect((err as StorageError).cause).toBe(originalError);
    }
  });

  it("succeeds silently on duplicate session_id (INSERT OR IGNORE)", async () => {
    const db = makeMockDb();
    await insertSession(db as unknown as D1Database, sampleMetadata);
    await insertSession(db as unknown as D1Database, sampleMetadata);
    // Both calls succeed without error
    expect(db._run).toHaveBeenCalledTimes(2);
  });
});
