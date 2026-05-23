import { describe, it, expect, vi } from "vitest";
import { storeSession } from "../../src/services/r2-store.js";
import { StorageError } from "../../src/errors.js";
import type { SessionMetadata } from "../../src/types/metadata.js";

function makeMockBucket() {
  const stored: Record<string, { body: any; options: any }> = {};
  return {
    stored,
    put: vi.fn(async (key: string, body: any, options?: any) => {
      stored[key] = { body, options };
      return {} as R2Object;
    }),
  } as unknown as R2Bucket & {
    stored: Record<string, { body: any; options: any }>;
    put: ReturnType<typeof vi.fn>;
  };
}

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

const sampleMarkdown = "# Session: sess-123\n\n## Turn 1\n\n### Prompt\n\nHello\n";
const sampleTranscript = '{"type":"user","message":{"role":"user","content":"Hello"}}\n';
const keyPrefix = "test-project/20260326T100000Z_sess-123/";

describe("R2 store", () => {
  it("writes session.md with correct content type", async () => {
    const bucket = makeMockBucket();
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);

    expect(bucket.put).toHaveBeenCalledWith(`${keyPrefix}session.md`, sampleMarkdown, {
      httpMetadata: { contentType: "text/markdown" },
    });
  });

  it("writes meta.json with correct content type", async () => {
    const bucket = makeMockBucket();
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);

    expect(bucket.put).toHaveBeenCalledWith(
      `${keyPrefix}meta.json`,
      JSON.stringify(sampleMetadata, null, 2),
      { httpMetadata: { contentType: "application/json" } },
    );
  });

  it("writes raw.jsonl with correct content type", async () => {
    const bucket = makeMockBucket();
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);

    expect(bucket.put).toHaveBeenCalledWith(`${keyPrefix}raw.jsonl`, sampleTranscript, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });
  });

  it("writes all three files in parallel via Promise.all", async () => {
    const bucket = makeMockBucket();
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);
    expect(bucket.put).toHaveBeenCalledTimes(3);
  });

  it("throws StorageError on R2 failure", async () => {
    const bucket = makeMockBucket();
    const originalError = new Error("R2 network error");
    bucket.put = vi.fn().mockRejectedValue(originalError);

    await expect(
      storeSession(bucket as unknown as R2Bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata),
    ).rejects.toThrow(StorageError);
  });

  it("preserves original error as cause", async () => {
    const bucket = makeMockBucket();
    const originalError = new Error("R2 network error");
    bucket.put = vi.fn().mockRejectedValue(originalError);

    try {
      await storeSession(
        bucket as unknown as R2Bucket,
        keyPrefix,
        sampleMarkdown,
        sampleTranscript,
        sampleMetadata,
      );
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(StorageError);
      expect((err as StorageError).cause).toBe(originalError);
    }
  });

  it("is idempotent — re-writing same prefix succeeds", async () => {
    const bucket = makeMockBucket();
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);
    await storeSession(bucket, keyPrefix, sampleMarkdown, sampleTranscript, sampleMetadata);
    expect(bucket.put).toHaveBeenCalledTimes(6);
  });
});
