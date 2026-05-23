import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";

describe("Health endpoint", () => {
  it("returns 200 with JSON status on GET /health", async () => {
    const response = await SELF.fetch("http://localhost/health");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json<{ status: string; timestamp: string }>();
    expect(body.status).toBe("ok");
    expect(body.timestamp).toBeTruthy();
    // Verify timestamp is valid ISO 8601
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  it("returns 404 JSON for unknown routes", async () => {
    const response = await SELF.fetch("http://localhost/unknown");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json<{ error: string }>();
    expect(body.error).toBe("not found");
  });

  it("returns 405 for GET to /ingest", async () => {
    const response = await SELF.fetch("http://localhost/ingest");
    expect(response.status).toBe(405);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json<{ error: string }>();
    expect(body.error).toBe("method not allowed");
  });
});
