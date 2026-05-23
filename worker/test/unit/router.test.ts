import { describe, it, expect } from "vitest";
import { route } from "../../src/router.js";

// Minimal stubs for Env and ExecutionContext
const stubEnv = {} as any;
const stubCtx = {} as any;

function makeRequest(path: string, method = "GET", headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${path}`, { method, headers });
}

const authHeaders = {
  "CF-Access-Client-Id": "test-id",
  "CF-Access-Client-Secret": "test-secret",
};

describe("Router", () => {
  describe("GET /health", () => {
    it("returns 200 with JSON body", async () => {
      const res = await route(makeRequest("/health"), stubEnv, stubCtx);
      expect(res.status).toBe(200);
      const body = await res.json<{ status: string; timestamp: string }>();
      expect(body.status).toBe("ok");
      expect(body.timestamp).toBeTruthy();
    });

    it("returns Content-Type: application/json", async () => {
      const res = await route(makeRequest("/health"), stubEnv, stubCtx);
      expect(res.headers.get("content-type")).toContain("application/json");
    });
  });

  describe("POST /ingest", () => {
    it("returns 401 without auth headers", async () => {
      const res = await route(makeRequest("/ingest", "POST"), stubEnv, stubCtx);
      expect(res.status).toBe(401);
    });

    it("runs auth before size guard", async () => {
      // Large payload but no auth — should get 401, not 413
      const res = await route(
        makeRequest("/ingest", "POST", { "Content-Length": "99999999" }),
        stubEnv,
        stubCtx,
      );
      expect(res.status).toBe(401);
    });

    it("returns 413 for oversized payload with auth", async () => {
      const res = await route(
        makeRequest("/ingest", "POST", {
          ...authHeaders,
          "Content-Length": "99999999",
        }),
        stubEnv,
        stubCtx,
      );
      expect(res.status).toBe(413);
    });

    it("returns 400 for invalid JSON body with auth", async () => {
      const req = new Request("http://localhost/ingest", {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json",
        },
        body: "not json",
      });
      const res = await route(req, stubEnv, stubCtx);
      expect(res.status).toBe(400);
    });
  });

  describe("GET /ingest", () => {
    it("returns 405 Method Not Allowed", async () => {
      const res = await route(makeRequest("/ingest"), stubEnv, stubCtx);
      expect(res.status).toBe(405);
      const body = await res.json<{ error: string }>();
      expect(body.error).toBe("method not allowed");
    });

    it("includes Allow: POST header", async () => {
      const res = await route(makeRequest("/ingest"), stubEnv, stubCtx);
      expect(res.headers.get("allow")).toBe("POST");
    });
  });

  describe("Unknown routes", () => {
    it("returns 404 for GET /nonexistent", async () => {
      const res = await route(makeRequest("/nonexistent"), stubEnv, stubCtx);
      expect(res.status).toBe(404);
      const body = await res.json<{ error: string }>();
      expect(body.error).toBe("not found");
    });

    it("returns 404 for POST /nonexistent", async () => {
      const res = await route(makeRequest("/nonexistent", "POST"), stubEnv, stubCtx);
      expect(res.status).toBe(404);
      const body = await res.json<{ error: string }>();
      expect(body.error).toBe("not found");
    });

    it("returns Content-Type: application/json for 404", async () => {
      const res = await route(makeRequest("/nope"), stubEnv, stubCtx);
      expect(res.headers.get("content-type")).toContain("application/json");
    });
  });
});
