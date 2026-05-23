import { describe, it, expect, beforeAll } from "vitest";
import { SELF, env } from "cloudflare:test";
import migrationSQL from "../../migrations/0001_initial.sql?raw";
import migration002SQL from "../../migrations/0002_add_owner.sql?raw";
import migration003SQL from "../../migrations/0003_search.sql?raw";
import minimalSession from "../fixtures/minimal-session.jsonl?raw";
import thinkingSession from "../fixtures/thinking-session.jsonl?raw";
import { chunkTranscript } from "../../src/services/chunker.js";
import { indexChunksToFts } from "../../src/services/fts-indexer.js";

const AUTH_HEADERS = {
  "CF-Access-Client-Id": "test-id",
  "CF-Access-Client-Secret": "test-secret",
};

function makeHeaders(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...AUTH_HEADERS,
    "Content-Type": "application/x-ndjson",
    "X-Session-Id": "sess-search-test",
    "X-Owner": "testowner",
    "X-Project-Dir": "/home/dev/project",
    "X-Cwd": "/home/dev/project",
    "X-Permission-Mode": "default",
    "X-Model": "claude-sonnet-4-20250514",
    "X-CC-Version": "1.0.42",
    "X-Session-End-Source": "user",
    "X-Git-Branch": "main",
    "X-Entrypoint": "direct",
    ...overrides,
  };
}

describe("Search endpoint (integration)", () => {
  beforeAll(async () => {
    // Apply migrations 0001 and 0002 (simple ; splitting works)
    const baseSQL = migrationSQL + "\n" + migration002SQL;
    const baseStatements = baseSQL
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of baseStatements) {
      await env.DB.prepare(stmt).run();
    }

    // Apply migration 0003 (no triggers, simple ; splitting works)
    const searchStatements = migration003SQL
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of searchStatements) {
      await env.DB.prepare(stmt).run();
    }

    // Ingest a session so we have data to search
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders(),
      body: minimalSession,
    });
    expect(response.status).toBe(200);

    // Ingest a second session with more content for search testing
    const response2 = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders({ "X-Session-Id": "sess-search-thinking" }),
      body: thinkingSession,
    });
    expect(response2.status).toBe(200);

    // Manually index chunks (waitUntil may not execute in test env)
    const chunks1 = chunkTranscript(minimalSession, "sess-search-test", "testowner", "project");
    const chunks2 = chunkTranscript(thinkingSession, "sess-search-thinking", "testowner", "project");
    await indexChunksToFts(env.DB, [...chunks1, ...chunks2]);
  });

  describe("GET /search", () => {
    it("returns 400 without q parameter", async () => {
      const res = await SELF.fetch("http://localhost/search", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(400);
      const body = await res.json<{ error: string }>();
      expect(body.error).toContain("Missing");
    });

    it("returns results without auth headers", async () => {
      const res = await SELF.fetch("http://localhost/search?q=hello&mode=keyword");
      expect(res.status).toBe(200);
    });

    it("returns results for matching keyword query", async () => {
      const res = await SELF.fetch("http://localhost/search?q=solution&mode=keyword", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      const body = await res.json<{ query: string; mode: string; total: number; results: unknown[] }>();
      expect(body.query).toBe("solution");
      expect(body.mode).toBe("keyword");
      expect(body.total).toBeGreaterThan(0);
      expect(body.results.length).toBeGreaterThan(0);
    });

    it("returns empty results for non-matching query", async () => {
      const res = await SELF.fetch("http://localhost/search?q=xyznonexistent12345&mode=keyword", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      const body = await res.json<{ total: number; results: unknown[] }>();
      expect(body.total).toBe(0);
    });
  });

  describe("GET /sessions", () => {
    it("returns paginated session list", async () => {
      const res = await SELF.fetch("http://localhost/sessions", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      const body = await res.json<{ total: number; sessions: unknown[] }>();
      expect(body.total).toBeGreaterThan(0);
      expect(body.sessions.length).toBeGreaterThan(0);
    });

    it("filters by owner", async () => {
      const res = await SELF.fetch("http://localhost/sessions?owner=nonexistent", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      const body = await res.json<{ total: number; sessions: unknown[] }>();
      expect(body.total).toBe(0);
    });
  });

  describe("GET /sessions/:id", () => {
    it("returns session detail for existing session", async () => {
      const res = await SELF.fetch("http://localhost/sessions/sess-search-test", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      const body = await res.json<{ session_id: string; project: string }>();
      expect(body.session_id).toBe("sess-search-test");
    });

    it("returns 404 for nonexistent session", async () => {
      const res = await SELF.fetch("http://localhost/sessions/nonexistent", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(404);
    });
  });

  describe("GET /sessions/:id/markdown", () => {
    it("returns markdown transcript", async () => {
      const res = await SELF.fetch("http://localhost/sessions/sess-search-test/markdown", {
        headers: AUTH_HEADERS,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/markdown");
      const text = await res.text();
      expect(text).toContain("# Session:");
    });
  });

  describe("Frontend pages", () => {
    it("GET / returns search page HTML", async () => {
      const res = await SELF.fetch("http://localhost/");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const text = await res.text();
      expect(text).toContain("Session Search");
    });

    it("GET /browse returns browse page HTML", async () => {
      const res = await SELF.fetch("http://localhost/browse");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const text = await res.text();
      expect(text).toContain("Sessions");
    });

    it("GET /view/:id returns detail page HTML", async () => {
      const res = await SELF.fetch("http://localhost/view/sess-search-test");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
    });
  });
});
