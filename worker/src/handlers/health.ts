/** GET /health — liveness probe, no auth required. */
export function handleHealth(): Response {
  return Response.json({ status: "ok", timestamp: new Date().toISOString() }, { status: 200 });
}
