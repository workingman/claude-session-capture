import { describe, it, expect, vi } from "vitest";

// Mock the reindex handler
vi.mock("../../src/handlers/reindex.js", () => ({
  handleReindex: vi.fn().mockResolvedValue(
    Response.json({ status: "ok", indexed: 0, skipped: 0, errors: 0 }),
  ),
}));

import { route } from "../../src/router.js";

function makeEnv() {
  return {
    DB: {} as D1Database,
    TRANSCRIPTS: {} as R2Bucket,
    AI: {} as Ai,
    VECTORIZE: {} as VectorizeIndex,
    EMBED_QUEUE: {} as Queue,
  } as any;
}

function makeCtx() {
  return { waitUntil: vi.fn() } as unknown as ExecutionContext;
}

describe("POST /admin/reindex route", () => {
  it("returns 401 without auth headers", async () => {
    const req = new Request("http://localhost/admin/reindex", { method: "POST" });
    const res = await route(req, makeEnv(), makeCtx());
    expect(res.status).toBe(401);
  });

  it("returns 405 for GET method", async () => {
    const req = new Request("http://localhost/admin/reindex", { method: "GET" });
    const res = await route(req, makeEnv(), makeCtx());
    expect(res.status).toBe(405);
  });

  it("dispatches to handleReindex with valid auth", async () => {
    const req = new Request("http://localhost/admin/reindex", {
      method: "POST",
      headers: {
        "CF-Access-Client-Id": "test-id",
        "CF-Access-Client-Secret": "test-secret",
      },
    });
    const res = await route(req, makeEnv(), makeCtx());
    expect(res.status).toBe(200);
    const body = await res.json<{ status: string }>();
    expect(body.status).toBe("ok");
  });
});
