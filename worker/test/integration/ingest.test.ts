import { describe, it, expect, beforeAll } from "vitest";
import { SELF, env } from "cloudflare:test";
import migrationSQL from "../../migrations/0001_initial.sql?raw";
import migration002SQL from "../../migrations/0002_add_owner.sql?raw";
import minimalSession from "../fixtures/minimal-session.jsonl?raw";

const AUTH_HEADERS = {
  "CF-Access-Client-Id": "test-id",
  "CF-Access-Client-Secret": "test-secret",
};

function makeHeaders(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...AUTH_HEADERS,
    "Content-Type": "application/x-ndjson",
    "X-Session-Id": "sess-minimal",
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

describe("Ingest endpoint (integration)", () => {
  beforeAll(async () => {
    // Apply migration
    const allSQL = migrationSQL + "\n" + migration002SQL;
    const statements = allSQL
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }
  });

  it("ingests a valid session: 200 + R2 objects + D1 row", async () => {
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders(),
      body: minimalSession,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const body = await response.json<{ status: string; session_id: string }>();
    expect(body.status).toBe("ok");
    expect(body.session_id).toBe("sess-minimal");

    // Verify R2: session.md
    const list = await env.TRANSCRIPTS.list();
    const mdKey = list.objects.find((o) => o.key.endsWith("/session.md"));
    expect(mdKey).toBeDefined();

    const mdObj = await env.TRANSCRIPTS.get(mdKey!.key);
    expect(mdObj).not.toBeNull();
    const mdText = await mdObj!.text();
    expect(mdText).toContain("# Session: sess-minimal");
    expect(mdText).toContain("Hello");
    expect(mdText).toContain("Hi there!");
    expect(mdObj!.httpMetadata?.contentType).toBe("text/markdown");

    // Verify R2: meta.json
    const metaKey = list.objects.find((o) => o.key.endsWith("/meta.json"));
    expect(metaKey).toBeDefined();

    const metaObj = await env.TRANSCRIPTS.get(metaKey!.key);
    expect(metaObj).not.toBeNull();
    const meta = await metaObj!.json<Record<string, unknown>>();
    expect(meta.session_id).toBe("sess-minimal");
    expect(meta.project).toBe("project");
    expect(metaObj!.httpMetadata?.contentType).toBe("application/json");

    // Verify D1
    const row = await env.DB.prepare("SELECT * FROM sessions WHERE session_id = ?")
      .bind("sess-minimal")
      .first<Record<string, unknown>>();

    expect(row).not.toBeNull();
    expect(row!.session_id).toBe("sess-minimal");
    expect(row!.project).toBe("project");
    expect(row!.primary_model).toBe("claude-sonnet-4-20250514");
    expect(row!.thinking_used).toBe(0);
    expect(JSON.parse(row!.models as string)).toContain("claude-sonnet-4-20250514");
  });

  it("returns 200 on duplicate ingest (idempotent)", async () => {
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders(),
      body: minimalSession,
    });

    expect(response.status).toBe(200);
    const body = await response.json<{ status: string; session_id: string }>();
    expect(body.status).toBe("ok");

    // Verify no duplicate row
    const count = await env.DB.prepare("SELECT COUNT(*) as cnt FROM sessions WHERE session_id = ?")
      .bind("sess-minimal")
      .first<{ cnt: number }>();
    expect(count!.cnt).toBe(1);
  });

  it("returns 400 for empty body", async () => {
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders(),
      body: "",
    });

    expect(response.status).toBe(400);
    const body = await response.json<{ error: string }>();
    expect(body.error).toBeTruthy();
  });

  it("returns 400 for missing X-Session-Id header", async () => {
    const headers = makeHeaders();
    delete headers["X-Session-Id"];
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers,
      body: minimalSession,
    });

    expect(response.status).toBe(400);
  });

  it("returns 400 for missing X-Owner header", async () => {
    const headers = makeHeaders();
    delete headers["X-Owner"];
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers,
      body: minimalSession,
    });

    expect(response.status).toBe(400);
  });

  it("returns 401 for missing auth headers", async () => {
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-ndjson",
        "X-Session-Id": "x",
        "X-Owner": "x",
        "X-Cwd": "/a",
      },
      body: minimalSession,
    });

    expect(response.status).toBe(401);
    const body = await response.json<{ error: string }>();
    expect(body.error).toBe("unauthorized");
  });

  it("returns 405 for GET /ingest", async () => {
    const response = await SELF.fetch("http://localhost/ingest");
    expect(response.status).toBe(405);
  });

  it("returns 400 for invalid JSONL transcript", async () => {
    const response = await SELF.fetch("http://localhost/ingest", {
      method: "POST",
      headers: makeHeaders({ "X-Session-Id": "bad-jsonl" }),
      body: "not\nvalid\njsonl\n",
    });

    expect(response.status).toBe(400);
    const body = await response.json<{ error: string }>();
    expect(body.error).toBeTruthy();
  });
});
