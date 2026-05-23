import { describe, it, expect } from "vitest";
import { checkSize } from "../../src/guards/size.js";

function makeRequest(contentLength?: string): Request {
  const headers: Record<string, string> = {};
  if (contentLength !== undefined) {
    headers["Content-Length"] = contentLength;
  }
  return new Request("http://localhost/ingest", {
    method: "POST",
    headers,
  });
}

describe("Size guard", () => {
  it("returns null when Content-Length is within limit", () => {
    const result = checkSize(makeRequest("1000"));
    expect(result).toBeNull();
  });

  it("returns null when Content-Length is exactly 10 MB", () => {
    const result = checkSize(makeRequest("10485760"));
    expect(result).toBeNull();
  });

  it("returns 413 when Content-Length exceeds 10 MB", async () => {
    const result = checkSize(makeRequest("10485761"));
    expect(result).not.toBeNull();
    expect(result!.status).toBe(413);
    const body = await result!.json<{ error: string; max_bytes: number }>();
    expect(body.error).toBe("payload too large");
    expect(body.max_bytes).toBe(10485760);
  });

  it("returns null when Content-Length header is absent", () => {
    const result = checkSize(makeRequest());
    expect(result).toBeNull();
  });

  it("returns null when Content-Length is not a number", () => {
    const result = checkSize(makeRequest("not-a-number"));
    expect(result).toBeNull();
  });

  it("returns Content-Type: application/json on 413", async () => {
    const result = checkSize(makeRequest("99999999"));
    expect(result!.headers.get("content-type")).toContain("application/json");
  });
});
