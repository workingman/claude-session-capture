import { describe, it, expect } from "vitest";
import { checkAuth } from "../../src/guards/auth.js";

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/ingest", {
    method: "POST",
    headers,
  });
}

describe("Auth guard", () => {
  it("returns null when Cf-Access-Jwt-Assertion present", () => {
    const result = checkAuth(
      makeRequest({ "Cf-Access-Jwt-Assertion": "eyJhbGciOi..." }),
    );
    expect(result).toBeNull();
  });

  it("returns null when CF-Access-Client-Id present (test fallback)", () => {
    const result = checkAuth(
      makeRequest({ "CF-Access-Client-Id": "some-id" }),
    );
    expect(result).toBeNull();
  });

  it("returns 401 when no auth headers present", async () => {
    const result = checkAuth(makeRequest());
    expect(result).not.toBeNull();
    expect(result!.status).toBe(401);
    const body = await result!.json<{ error: string }>();
    expect(body.error).toBe("unauthorized");
  });

  it("returns Content-Type: application/json on 401", async () => {
    const result = checkAuth(makeRequest());
    expect(result!.headers.get("content-type")).toContain("application/json");
  });
});
