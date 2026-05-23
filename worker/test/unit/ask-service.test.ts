/**
 * Unit tests for the ask service pure functions.
 * Does NOT test Claude API calls — only prompt construction,
 * score-floor logic, and citation extraction.
 */

import { describe, it, expect } from "vitest";
import {
  applyScoreFloor,
  buildUserMessage,
  extractCitations,
  SCORE_FLOOR,
  FLOOR_MIN_CHUNKS,
  RETRIEVAL_K,
} from "../../src/services/ask.js";
import type { SearchResult } from "../../src/types/search.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeChunk(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    session_id: "ses_001",
    chunk_id: "c001",
    turn_index: 1,
    score: 1.0,
    snippet: "This is a test snippet.",
    owner: "geoff",
    project: "my-project",
    timestamp: "2024-01-15T10:00:00Z",
    timestamp_start: "2024-01-15T10:00:00Z",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// applyScoreFloor
// ---------------------------------------------------------------------------

describe("applyScoreFloor", () => {
  it("returns empty array for empty input", () => {
    expect(applyScoreFloor([])).toEqual([]);
  });

  it("keeps all chunks when all scores are at or above floor", () => {
    const chunks = [
      makeChunk({ score: 1.0 }),
      makeChunk({ score: 0.80 }),
      makeChunk({ score: 0.75 }),
    ];
    const result = applyScoreFloor(chunks);
    expect(result).toHaveLength(3);
  });

  it("filters chunks below floor fraction of top score when enough pass floor", () => {
    // 4 chunks pass floor (scores 1.0, 0.90, 0.80, 0.76 are all >= 0.75*1.0)
    // 2 chunks fail (0.50, 0.20) — and since >=FLOOR_MIN_CHUNKS (3) pass, no fallback
    const chunks = [
      makeChunk({ score: 1.0 }),
      makeChunk({ score: 0.90 }),
      makeChunk({ score: 0.80 }),
      makeChunk({ score: 0.76 }),
      makeChunk({ score: 0.50 }), // fails floor: 0.50/1.0 = 0.50 < 0.75
      makeChunk({ score: 0.20 }), // fails floor
    ];
    const result = applyScoreFloor(chunks);
    expect(result).toHaveLength(4);
    expect(result[0].score).toBe(1.0);
    expect(result[3].score).toBe(0.76);
  });

  it("falls back to FLOOR_MIN_CHUNKS when floor filters too aggressively", () => {
    // All chunks have low relative scores — floor would cut to 1
    const chunks = [
      makeChunk({ score: 1.0 }),
      makeChunk({ score: 0.10 }),
      makeChunk({ score: 0.08 }),
      makeChunk({ score: 0.06 }),
      makeChunk({ score: 0.04 }),
    ];
    const result = applyScoreFloor(chunks);
    // Only top-1 passes floor, but fallback returns FLOOR_MIN_CHUNKS
    expect(result).toHaveLength(FLOOR_MIN_CHUNKS);
    expect(result[0].score).toBe(1.0);
  });

  it("handles a single chunk with any score", () => {
    const chunks = [makeChunk({ score: 0.5 })];
    const result = applyScoreFloor(chunks);
    expect(result).toHaveLength(1);
  });

  it("handles zero top score gracefully by returning FLOOR_MIN_CHUNKS", () => {
    // When top score is 0 we return slice(0, FLOOR_MIN_CHUNKS)
    const chunks = Array.from({ length: 5 }, () => makeChunk({ score: 0 }));
    const result = applyScoreFloor(chunks);
    expect(result).toHaveLength(FLOOR_MIN_CHUNKS);
  });
});

// ---------------------------------------------------------------------------
// buildUserMessage
// ---------------------------------------------------------------------------

describe("buildUserMessage", () => {
  it("includes the question text", () => {
    const chunks = [makeChunk()];
    const msg = buildUserMessage(chunks, "What did I work on?");
    expect(msg).toContain("What did I work on?");
  });

  it("numbers chunks starting from 1", () => {
    const chunks = [makeChunk({ snippet: "First chunk" }), makeChunk({ snippet: "Second chunk" })];
    const msg = buildUserMessage(chunks, "test");
    expect(msg).toContain("[1]");
    expect(msg).toContain("[2]");
    expect(msg).not.toContain("[0]");
  });

  it("includes project and snippet for each chunk", () => {
    const chunks = [makeChunk({ project: "acme-app", snippet: "worked on auth" })];
    const msg = buildUserMessage(chunks, "test");
    expect(msg).toContain("acme-app");
    expect(msg).toContain("worked on auth");
  });

  it("includes formatted date from timestamp_start", () => {
    const chunks = [makeChunk({ timestamp_start: "2024-03-20T14:00:00Z" })];
    const msg = buildUserMessage(chunks, "test");
    expect(msg).toContain("2024-03-20");
  });

  it("falls back to timestamp when timestamp_start is absent", () => {
    const chunks = [makeChunk({ timestamp_start: undefined, timestamp: "2024-05-01T00:00:00Z" })];
    const msg = buildUserMessage(chunks, "test");
    expect(msg).toContain("2024-05-01");
  });
});

// ---------------------------------------------------------------------------
// extractCitations
// ---------------------------------------------------------------------------

describe("extractCitations", () => {
  const chunks = [
    makeChunk({ session_id: "s1", turn_index: 1, project: "proj-a", snippet: "snippet a" }),
    makeChunk({ session_id: "s2", turn_index: 3, project: "proj-b", snippet: "snippet b" }),
    makeChunk({ session_id: "s3", turn_index: 7, project: "proj-c", snippet: "snippet c" }),
  ];

  it("returns empty array when answer has no citations", () => {
    const result = extractCitations("No citations here.", chunks);
    expect(result).toEqual([]);
  });

  it("extracts single citation", () => {
    const result = extractCitations("Based on [1], the answer is X.", chunks);
    expect(result).toHaveLength(1);
    expect(result[0].session_id).toBe("s1");
    expect(result[0].project).toBe("proj-a");
  });

  it("extracts multiple citations in document order", () => {
    const result = extractCitations("See [3] and also [1].", chunks);
    expect(result).toHaveLength(2);
    expect(result[0].session_id).toBe("s3"); // [3] appears first
    expect(result[1].session_id).toBe("s1");
  });

  it("deduplicates repeated citation indices", () => {
    const result = extractCitations("[1] says X. [1] also says Y.", chunks);
    expect(result).toHaveLength(1);
    expect(result[0].session_id).toBe("s1");
  });

  it("ignores out-of-range indices", () => {
    const result = extractCitations("See [99] and [0].", chunks);
    expect(result).toHaveLength(0);
  });

  it("handles adjacent citation brackets like [1][2]", () => {
    const result = extractCitations("Both [1][2] confirm this.", chunks);
    expect(result).toHaveLength(2);
    expect(result[0].session_id).toBe("s1");
    expect(result[1].session_id).toBe("s2");
  });

  it("populates snippet on citation", () => {
    const result = extractCitations("[2] is relevant.", chunks);
    expect(result[0].snippet).toBe("snippet b");
  });
});

// ---------------------------------------------------------------------------
// Constants sanity check
// ---------------------------------------------------------------------------

describe("constants", () => {
  it("RETRIEVAL_K is 8", () => {
    expect(RETRIEVAL_K).toBe(8);
  });

  it("SCORE_FLOOR is 0.75", () => {
    expect(SCORE_FLOOR).toBe(0.75);
  });

  it("FLOOR_MIN_CHUNKS is positive", () => {
    expect(FLOOR_MIN_CHUNKS).toBeGreaterThan(0);
  });
});
