/**
 * Search service — keyword, semantic, and hybrid search.
 * Shared enrichFromD1 helper hydrates chunk IDs from D1.
 */

import type { SearchParams, SearchResult } from "../types/search.js";
import { embedQuery } from "./embedding.js";
import type { RankedItem } from "./rrf.js";
import { sortedFusion } from "./rrf.js";

const ENRICH_BATCH_SIZE = 50;

/**
 * Hydrate chunk IDs into full SearchResult objects by JOINing chunks + sessions.
 * Score defaults to 0 — callers assign the real score.
 * Batches the IN clause in groups of 50 to stay within D1 bind-parameter limits.
 */
export async function enrichFromD1(
  db: D1Database,
  chunkIds: string[],
): Promise<Map<string, SearchResult>> {
  if (chunkIds.length === 0) return new Map();

  const results = new Map<string, SearchResult>();

  for (let i = 0; i < chunkIds.length; i += ENRICH_BATCH_SIZE) {
    const batch = chunkIds.slice(i, i + ENRICH_BATCH_SIZE);
    const placeholders = batch.map((_, idx) => `?${idx + 1}`).join(", ");

    const sql = `
      SELECT c.chunk_id, c.session_id, c.turn_index, c.text, c.owner, c.project, c.timestamp,
             s.primary_model, s.git_branch, s.r2_key_prefix, s.timestamp_start
      FROM chunks c
      LEFT JOIN sessions s ON c.session_id = s.session_id
      WHERE c.chunk_id IN (${placeholders})
    `;

    const result = await db.prepare(sql).bind(...batch).all();

    for (const row of (result.results ?? []) as Record<string, unknown>[]) {
      results.set(row.chunk_id as string, {
        session_id: row.session_id as string,
        chunk_id: row.chunk_id as string,
        turn_index: row.turn_index as number,
        score: 0,
        snippet: truncateSnippet(row.text as string, 300),
        owner: row.owner as string,
        project: row.project as string,
        timestamp: row.timestamp as string,
        primary_model: (row.primary_model as string) ?? undefined,
        git_branch: (row.git_branch as string) ?? null,
        r2_key_prefix: (row.r2_key_prefix as string) ?? undefined,
        timestamp_start: (row.timestamp_start as string) ?? undefined,
      });
    }
  }

  return results;
}

/** Sanitise a raw user query for FTS5 MATCH by quoting each token. */
function fts5Quote(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `"${t.replace(/"/g, '""')}"`)
    .join(" ");
}

/** BM25 keyword search over the chunks_fts table. */
export async function searchKeyword(
  db: D1Database,
  params: SearchParams,
): Promise<SearchResult[]> {
  const conditions: string[] = ["chunks_fts MATCH ?1"];
  const bindings: (string | number)[] = [fts5Quote(params.query)];
  let bindIdx = 2;

  if (params.owner) {
    conditions.push(`f.owner = ?${bindIdx}`);
    bindings.push(params.owner);
    bindIdx++;
  }
  if (params.project) {
    conditions.push(`f.project = ?${bindIdx}`);
    bindings.push(params.project);
    bindIdx++;
  }

  const where = conditions.join(" AND ");

  const sql = `
    SELECT f.chunk_id, bm25(chunks_fts) AS score
    FROM chunks_fts f
    WHERE ${where}
    ORDER BY bm25(chunks_fts)
    LIMIT ?${bindIdx}
  `;
  bindings.push(params.limit);

  const ftsResult = await db.prepare(sql).bind(...bindings).all();
  const rows = (ftsResult.results ?? []) as Record<string, unknown>[];

  if (rows.length === 0) return [];

  const chunkIds = rows.map((r) => r.chunk_id as string);
  const scores = new Map(rows.map((r) => [r.chunk_id as string, Math.abs(r.score as number)]));

  const enriched = await enrichFromD1(db, chunkIds);

  // Return in BM25 score order, merging scores
  const results: SearchResult[] = [];
  for (const id of chunkIds) {
    const item = enriched.get(id);
    if (item) {
      results.push({ ...item, score: scores.get(id) ?? 0 });
    }
  }
  return results;
}

/** Semantic search via Vectorize similarity + D1 enrichment. */
export async function searchSemantic(
  ai: Ai,
  vectorize: VectorizeIndex,
  db: D1Database,
  params: SearchParams,
): Promise<SearchResult[]> {
  const queryVec = await embedQuery(ai, params.query);

  const filter: Record<string, string> = {};
  if (params.owner) filter.owner = params.owner;
  if (params.project) filter.project = params.project;

  const vecResult = await vectorize.query(queryVec, {
    topK: params.limit,
    returnMetadata: "all",
    filter: Object.keys(filter).length > 0 ? filter : undefined,
  });

  const matches = vecResult.matches ?? [];
  if (matches.length === 0) return [];

  const chunkIds = matches.map((m) => m.id);
  const scores = new Map(matches.map((m) => [m.id, m.score]));

  const enriched = await enrichFromD1(db, chunkIds);

  // Return in similarity score order (Vectorize already returns descending)
  const results: SearchResult[] = [];
  for (const id of chunkIds) {
    const item = enriched.get(id);
    if (item) {
      results.push({ ...item, score: scores.get(id) ?? 0 });
    }
  }
  return results;
}

/** Hybrid search: parallel BM25 + semantic, fused via Reciprocal Rank Fusion. */
export async function searchHybrid(
  ai: Ai,
  vectorize: VectorizeIndex,
  db: D1Database,
  params: SearchParams,
): Promise<SearchResult[]> {
  const overFetchLimit = 2 * params.limit;

  const queryVec = await embedQuery(ai, params.query);

  // Build Vectorize metadata filter
  const filter: Record<string, string> = {};
  if (params.owner) filter.owner = params.owner;
  if (params.project) filter.project = params.project;

  // Run BM25 and Vectorize in parallel, both over-fetching at 2x
  const [bm25Results, vecResult] = await Promise.all([
    searchKeyword(db, { ...params, limit: overFetchLimit }),
    vectorize.query(queryVec, {
      topK: overFetchLimit,
      returnMetadata: "all",
      filter: Object.keys(filter).length > 0 ? filter : undefined,
    }),
  ]);

  // Convert to RankedItem arrays (1-based rank)
  const bm25Ranked: RankedItem[] = bm25Results.map((r, i) => ({
    chunk_id: r.chunk_id,
    rank: i + 1,
  }));

  const vecMatches = vecResult.matches ?? [];
  const semanticRanked: RankedItem[] = vecMatches.map((m, i) => ({
    chunk_id: m.id,
    rank: i + 1,
  }));

  // Fuse rankings
  const fused = sortedFusion(bm25Ranked, semanticRanked);
  const topFused = fused.slice(0, params.limit);

  if (topFused.length === 0) return [];

  // Enrich top results from D1
  const topChunkIds = topFused.map((f) => f.chunk_id);
  const fusedScores = new Map(topFused.map((f) => [f.chunk_id, f.score]));
  const enriched = await enrichFromD1(db, topChunkIds);

  // Return in fused score order
  const results: SearchResult[] = [];
  for (const id of topChunkIds) {
    const item = enriched.get(id);
    if (item) {
      results.push({ ...item, score: fusedScores.get(id) ?? 0 });
    }
  }
  return results;
}

function truncateSnippet(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + "...";
}
