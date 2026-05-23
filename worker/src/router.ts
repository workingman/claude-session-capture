import type { Env } from "./index.js";
import { handleHealth } from "./handlers/health.js";
import { handleIngest } from "./handlers/ingest.js";
import { handleSearch } from "./handlers/search.js";
import { handleAsk } from "./handlers/ask.js";
import { handleSessionsList, handleSessionDetail, handleSessionMarkdown } from "./handlers/sessions.js";
import { handleFrontendSearch, handleFrontendBrowse, handleFrontendView, handleFrontendAsk } from "./handlers/frontend.js";
import { handleReindex } from "./handlers/reindex.js";
import { handleReembed } from "./handlers/reembed.js";
import { checkAuth } from "./guards/auth.js";
import { checkSize } from "./guards/size.js";

/** Central route dispatch. Returns a Response for every request. */
export async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  // GET /health — liveness probe
  if (pathname === "/health" && method === "GET") {
    return handleHealth();
  }

  // POST /ingest — session ingest
  if (pathname === "/ingest") {
    if (method !== "POST") {
      return Response.json(
        { error: "method not allowed" },
        { status: 405, headers: { Allow: "POST" } },
      );
    }

    // Guards: auth first, then size
    const authResponse = checkAuth(request);
    if (authResponse) return authResponse;

    const sizeResponse = checkSize(request);
    if (sizeResponse) return sizeResponse;

    return handleIngest(request, env, ctx);
  }

  // POST /admin/reindex — batch reindex unindexed sessions
  if (pathname === "/admin/reindex") {
    if (method !== "POST") {
      return Response.json(
        { error: "method not allowed" },
        { status: 405, headers: { Allow: "POST" } },
      );
    }

    const authResponse = checkAuth(request);
    if (authResponse) return authResponse;

    return handleReindex(request, env);
  }

  // POST /admin/reembed — re-enqueue existing chunks for re-embedding
  if (pathname === "/admin/reembed") {
    if (method !== "POST") {
      return Response.json(
        { error: "method not allowed" },
        { status: 405, headers: { Allow: "POST" } },
      );
    }

    const authResponse = checkAuth(request);
    if (authResponse) return authResponse;

    return handleReembed(request, env);
  }

  // ── Search & Sessions API ──────────────────────────────────────────

  // GET /search — search API
  if (pathname === "/search" && method === "GET") {
    return handleSearch(request, env);
  }

  // POST /ask — RAG question answering
  if (pathname === "/ask" && method === "POST") {
    return handleAsk(request, env);
  }

  // GET /sessions — list sessions
  if (pathname === "/sessions" && method === "GET") {
    return handleSessionsList(request, env);
  }

  // GET /sessions/:id/markdown — session transcript
  const mdMatch = pathname.match(/^\/sessions\/([^/]+)\/markdown$/);
  if (mdMatch && method === "GET") {
    return handleSessionMarkdown(mdMatch[1], env);
  }

  // GET /sessions/:id — session detail
  const detailMatch = pathname.match(/^\/sessions\/([^/]+)$/);
  if (detailMatch && method === "GET") {
    return handleSessionDetail(detailMatch[1], env);
  }

  // ── Frontend (HTML pages) ──────────────────────────────────────────

  // GET / — search page
  if (pathname === "/" && method === "GET") {
    return handleFrontendSearch();
  }

  // GET /browse — sessions list page
  if (pathname === "/browse" && method === "GET") {
    return handleFrontendBrowse();
  }

  // GET /ask — ask page
  if (pathname === "/ask" && method === "GET") {
    return handleFrontendAsk();
  }

  // GET /view/:id — session detail page
  const viewMatch = pathname.match(/^\/view\/([^/]+)$/);
  if (viewMatch && method === "GET") {
    return handleFrontendView(viewMatch[1]);
  }

  // Fallback — 404
  return Response.json({ error: "not found" }, { status: 404 });
}
