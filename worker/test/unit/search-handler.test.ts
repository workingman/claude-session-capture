import { describe, it, expect, vi } from "vitest";

/**
 * Tests for the search handler dispatch logic.
 * We mock the search service functions and verify the handler calls the right one.
 */

// Mock the search service module before importing the handler
vi.mock("../../src/services/search.js", () => ({
  searchKeyword: vi.fn().mockResolvedValue([]),
  searchSemantic: vi.fn().mockResolvedValue([]),
  searchHybrid: vi.fn().mockResolvedValue([]),
}));

import { handleSearch } from "../../src/handlers/search.js";
import { searchKeyword, searchSemantic, searchHybrid } from "../../src/services/search.js";

function makeEnv() {
  return {
    DB: {} as D1Database,
    AI: {} as Ai,
    VECTORIZE: {} as VectorizeIndex,
  } as any;
}

function makeRequest(url: string): Request {
  return new Request(url);
}

describe("Search handler dispatch", () => {
  it("defaults to hybrid mode when no mode specified", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search?q=test"), env);
    const body = await res.json<{ mode: string }>();
    expect(body.mode).toBe("hybrid");
    expect(searchHybrid).toHaveBeenCalled();
  });

  it("dispatches mode=keyword to searchKeyword", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search?q=test&mode=keyword"), env);
    expect(res.status).toBe(200);
    const body = await res.json<{ mode: string }>();
    expect(body.mode).toBe("keyword");
    expect(searchKeyword).toHaveBeenCalled();
  });

  it("dispatches mode=semantic to searchSemantic", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search?q=test&mode=semantic"), env);
    expect(res.status).toBe(200);
    const body = await res.json<{ mode: string }>();
    expect(body.mode).toBe("semantic");
    expect(searchSemantic).toHaveBeenCalled();
  });

  it("dispatches mode=hybrid to searchHybrid", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search?q=test&mode=hybrid"), env);
    expect(res.status).toBe(200);
    const body = await res.json<{ mode: string }>();
    expect(body.mode).toBe("hybrid");
    expect(searchHybrid).toHaveBeenCalled();
  });

  it("returns 400 for invalid mode", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search?q=test&mode=invalid"), env);
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string }>();
    expect(body.error).toContain("Invalid mode");
    expect(body.error).toContain("invalid");
  });

  it("returns 400 when q parameter is missing", async () => {
    const env = makeEnv();
    const res = await handleSearch(makeRequest("http://localhost/search"), env);
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string }>();
    expect(body.error).toContain("Missing");
  });

  it("passes env.AI and env.VECTORIZE to semantic search", async () => {
    const env = makeEnv();
    await handleSearch(makeRequest("http://localhost/search?q=test&mode=semantic"), env);
    const calls = (searchSemantic as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[calls.length - 1][0]).toBe(env.AI);
    expect(calls[calls.length - 1][1]).toBe(env.VECTORIZE);
    expect(calls[calls.length - 1][2]).toBe(env.DB);
  });
});
