/**
 * RAG ask service — retrieval + generation for the /ask endpoint.
 *
 * Generation model is selected by the GENERATION_MODEL env var:
 *   "claude"  → Anthropic Claude API (default)
 *   "llama"   → Workers AI Llama (fallback, not yet wired in UI)
 *
 * Prompt caching: the system prompt is marked with cache_control so it is
 * cached across repeated questions. The chunk context block is per-query and
 * sits outside the cache boundary. Only the system prompt is stable enough
 * to cache reliably.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { SearchResult } from "../types/search.js";

/** k and score floor for retrieval. */
export const RETRIEVAL_K = 8;
export const SCORE_FLOOR = 0.75; // fraction of top score
export const FLOOR_MIN_CHUNKS = 3; // fallback minimum if floor filters too aggressively

/** One grounded citation returned to the caller. */
export interface Citation {
  session_id: string;
  turn_index: number;
  project: string;
  timestamp: string;
  snippet: string;
}

export interface AskResult {
  answer: string;
  citations: Citation[];
  model: string;
  retrieval: {
    k: number;
    floor: number;
    returned: number;
  };
}

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

/** Stable system prompt — suitable for prompt caching. */
export const SYSTEM_PROMPT = `You are a helpful assistant that answers questions about a developer's \
Claude Code session history. You will be given a set of numbered source chunks retrieved from their \
session transcripts. Answer the question using ONLY information present in those chunks.

Rules:
- Cite every factual claim with a bracketed index like [1], [2], etc. referencing the chunk number.
- You may cite multiple chunks for a single claim: [1][3].
- If the provided chunks do not contain enough information to answer the question, respond with \
exactly: "I don't have enough information in the provided session history to answer that."
- Do not speculate or add information not found in the chunks.
- Be concise. Prefer bullet points for lists of facts.`;

/** Build the user message containing retrieved chunks + the query. */
export function buildUserMessage(chunks: SearchResult[], query: string): string {
  const context = chunks
    .map((c, i) => {
      const idx = i + 1;
      const ts = c.timestamp_start
        ? new Date(c.timestamp_start).toISOString().slice(0, 10)
        : (c.timestamp ? c.timestamp.slice(0, 10) : "unknown date");
      return `[${idx}] Project: ${c.project} | Date: ${ts} | Turn: ${c.turn_index}\n${c.snippet}`;
    })
    .join("\n\n---\n\n");

  return `Source chunks:\n\n${context}\n\n---\n\nQuestion: ${query}`;
}

// ---------------------------------------------------------------------------
// Score-floor filtering
// ---------------------------------------------------------------------------

/**
 * Apply score floor: keep chunks whose score >= floor * topScore.
 * If that would yield fewer than FLOOR_MIN_CHUNKS results, fall back to
 * returning the top FLOOR_MIN_CHUNKS instead (avoids empty answers on
 * slightly off-distribution queries).
 */
export function applyScoreFloor(results: SearchResult[]): SearchResult[] {
  if (results.length === 0) return [];

  const topScore = results[0]?.score ?? 0;
  if (topScore === 0) return results.slice(0, FLOOR_MIN_CHUNKS);

  const aboveFloor = results.filter((r) => r.score / topScore >= SCORE_FLOOR);
  if (aboveFloor.length >= FLOOR_MIN_CHUNKS) return aboveFloor;

  // Floor filtered too aggressively — return top FLOOR_MIN_CHUNKS
  return results.slice(0, FLOOR_MIN_CHUNKS);
}

// ---------------------------------------------------------------------------
// Citation extraction
// ---------------------------------------------------------------------------

/**
 * Parse bracketed indices [1][2] from the answer and map them to citations.
 * Returns citations in the order they first appear in the answer text.
 */
export function extractCitations(answer: string, chunks: SearchResult[]): Citation[] {
  const seen = new Set<number>();
  const citations: Citation[] = [];

  // Match all [N] occurrences in document order
  const pattern = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(answer)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    const idx = parseInt(raw, 10) - 1; // convert to 0-based
    if (!seen.has(idx) && idx >= 0 && idx < chunks.length) {
      seen.add(idx);
      const c = chunks[idx];
      if (!c) continue;
      citations.push({
        session_id: c.session_id,
        turn_index: c.turn_index,
        project: c.project,
        timestamp: c.timestamp_start ?? c.timestamp ?? "",
        snippet: c.snippet,
      });
    }
  }
  return citations;
}

// ---------------------------------------------------------------------------
// Generation — Claude (primary)
// ---------------------------------------------------------------------------

async function generateWithClaude(
  apiKey: string,
  chunks: SearchResult[],
  query: string,
): Promise<{ answer: string; model: string }> {
  const client = new Anthropic({ apiKey });

  const userMessage = buildUserMessage(chunks, query);

  const response = await client.messages.create({
    model: "claude-opus-4-6",
    max_tokens: 1024,
    // System prompt with cache_control — cached across repeated calls.
    // The chunk context lives in the user turn and changes per query,
    // so it is intentionally outside the cache boundary.
    system: [
      {
        type: "text",
        text: SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [
      {
        role: "user",
        content: userMessage,
      },
    ],
  });

  const textBlock = response.content.find((b) => b.type === "text");
  const answer = textBlock && textBlock.type === "text" ? textBlock.text : "";

  return { answer, model: `claude-opus-4-6` };
}

// ---------------------------------------------------------------------------
// Generation — Llama fallback (Workers AI)
// ---------------------------------------------------------------------------

async function generateWithLlama(
  ai: Ai,
  chunks: SearchResult[],
  query: string,
): Promise<{ answer: string; model: string }> {
  const userMessage = buildUserMessage(chunks, query);
  const prompt = `${SYSTEM_PROMPT}\n\n${userMessage}`;

  const response = await (ai.run as (model: string, opts: { prompt: string }) => Promise<{ response?: string }>)(
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    { prompt },
  );

  return {
    answer: response?.response ?? "",
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function generateAnswer(
  chunks: SearchResult[],
  query: string,
  generationModel: string,
  anthropicApiKey: string | undefined,
  ai: Ai,
): Promise<AskResult> {
  const filtered = applyScoreFloor(chunks);

  let answer: string;
  let model: string;

  if (generationModel === "llama") {
    ({ answer, model } = await generateWithLlama(ai, filtered, query));
  } else {
    // Default: claude
    if (!anthropicApiKey) {
      throw new Error("ANTHROPIC_API_KEY is not configured");
    }
    ({ answer, model } = await generateWithClaude(anthropicApiKey, filtered, query));
  }

  const citations = extractCitations(answer, filtered);

  return {
    answer,
    citations,
    model,
    retrieval: {
      k: RETRIEVAL_K,
      floor: SCORE_FLOOR,
      returned: filtered.length,
    },
  };
}
