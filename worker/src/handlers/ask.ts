/**
 * POST /ask — RAG question-answering over session history.
 *
 * Body: { query: string, k?: number }
 * Returns: { answer, citations, model, retrieval }
 */

import type { Env } from "../index.js";
import { searchHybrid } from "../services/search.js";
import { generateAnswer, RETRIEVAL_K } from "../services/ask.js";

export async function handleAsk(request: Request, env: Env): Promise<Response> {
  let body: { query?: unknown; k?: unknown } = {};
  try {
    const text = await request.text();
    if (text.length > 0) body = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return Response.json({ error: "Missing required field 'query'" }, { status: 400 });
  }

  const k = typeof body.k === "number" ? Math.min(Math.max(Math.round(body.k), 1), 20) : RETRIEVAL_K;

  // Retrieve top-k chunks via hybrid search
  const searchResults = await searchHybrid(env.AI, env.VECTORIZE, env.DB, {
    query,
    mode: "hybrid",
    limit: k,
  });

  // Generate grounded answer
  try {
    const result = await generateAnswer(
      searchResults,
      query,
      env.GENERATION_MODEL ?? "claude",
      env.ANTHROPIC_API_KEY,
      env.AI,
    );

    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "generation failed";
    return Response.json({ error: message }, { status: 502 });
  }
}
