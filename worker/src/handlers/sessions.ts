import type { Env } from "../index.js";

/** GET /sessions?owner=...&project=...&limit=...&offset=... */
export async function handleSessionsList(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const owner = url.searchParams.get("owner");
  const project = url.searchParams.get("project");
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "50", 10) || 50, 1), 200);
  const offset = Math.max(parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);

  const conditions: string[] = [];
  const bindings: (string | number)[] = [];
  let idx = 1;

  if (owner) {
    conditions.push(`owner = ?${idx}`);
    bindings.push(owner);
    idx++;
  }
  if (project) {
    conditions.push(`project = ?${idx}`);
    bindings.push(project);
    idx++;
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countSql = `SELECT COUNT(*) as total FROM sessions ${where}`;
  const countResult = await env.DB.prepare(countSql).bind(...bindings).first<{ total: number }>();
  const total = countResult?.total ?? 0;

  const sql = `
    SELECT session_id, owner, project, primary_model, git_branch,
           timestamp_start, timestamp_end, turn_count,
           total_input_tokens, total_output_tokens, message_count,
           r2_key_prefix
    FROM sessions
    ${where}
    ORDER BY timestamp_start DESC
    LIMIT ?${idx} OFFSET ?${idx + 1}
  `;
  bindings.push(limit, offset);

  const result = await env.DB.prepare(sql).bind(...bindings).all();

  return Response.json({
    total,
    limit,
    offset,
    sessions: result.results ?? [],
  });
}

/** GET /sessions/:id */
export async function handleSessionDetail(sessionId: string, env: Env): Promise<Response> {
  const row = await env.DB.prepare("SELECT * FROM sessions WHERE session_id = ?")
    .bind(sessionId)
    .first();

  if (!row) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  return Response.json(row);
}

/** GET /sessions/:id/markdown */
export async function handleSessionMarkdown(sessionId: string, env: Env): Promise<Response> {
  const row = await env.DB.prepare("SELECT r2_key_prefix FROM sessions WHERE session_id = ?")
    .bind(sessionId)
    .first<{ r2_key_prefix: string }>();

  if (!row) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  const obj = await env.TRANSCRIPTS.get(`${row.r2_key_prefix}session.md`);
  if (!obj) {
    return Response.json({ error: "transcript not found in R2" }, { status: 404 });
  }

  return new Response(obj.body, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
}
