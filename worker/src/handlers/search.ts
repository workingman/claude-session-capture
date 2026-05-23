import type { Env } from "../index.js";
import type { SearchMode, SearchResponse } from "../types/search.js";
import { searchKeyword, searchSemantic, searchHybrid } from "../services/search.js";

const VALID_MODES: Set<string> = new Set(["keyword", "semantic", "hybrid"]);

/** GET /search?q=...&mode=...&owner=...&project=...&limit=... */
export async function handleSearch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim();

  if (!query) {
    return Response.json({ error: "Missing required parameter 'q'" }, { status: 400 });
  }

  const modeRaw = url.searchParams.get("mode") ?? "hybrid";
  if (!VALID_MODES.has(modeRaw)) {
    return Response.json(
      { error: `Invalid mode '${modeRaw}'. Must be one of: keyword, semantic, hybrid` },
      { status: 400 },
    );
  }
  const mode = modeRaw as SearchMode;

  const owner = url.searchParams.get("owner") ?? undefined;
  const project = url.searchParams.get("project") ?? undefined;
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "20", 10) || 20, 1), 100);

  const params = { query, mode, owner, project, limit };

  let results;
  switch (mode) {
    case "keyword":
      results = await searchKeyword(env.DB, params);
      break;
    case "semantic":
      results = await searchSemantic(env.AI, env.VECTORIZE, env.DB, params);
      break;
    case "hybrid":
      results = await searchHybrid(env.AI, env.VECTORIZE, env.DB, params);
      break;
  }

  const response: SearchResponse = {
    query,
    mode,
    total: results.length,
    results,
  };

  return Response.json(response);
}
