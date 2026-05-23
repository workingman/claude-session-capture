import { describe, it, expect } from "vitest";
import {
  sanitizeProjectName,
  formatTimestamp,
  buildR2KeyPrefix,
} from "../../src/services/r2-key.js";

describe("sanitizeProjectName", () => {
  it("extracts and lowercases basename from an absolute path", () => {
    expect(sanitizeProjectName("/Users/dev/Acme-API")).toBe("acme-api");
  });

  it("replaces special characters with hyphens", () => {
    expect(sanitizeProjectName("/home/user/My Project (v2)")).toBe("my-project-v2");
  });

  it("preserves underscores", () => {
    expect(sanitizeProjectName("/home/user/my_project")).toBe("my_project");
  });

  it("strips leading and trailing hyphens", () => {
    expect(sanitizeProjectName("/home/user/---weird---")).toBe("weird");
  });

  it("collapses multiple consecutive hyphens", () => {
    expect(sanitizeProjectName("/home/user/a...b...c")).toBe("a-b-c");
  });

  it("returns empty string for empty input", () => {
    expect(sanitizeProjectName("")).toBe("");
  });

  it("handles paths with trailing slashes", () => {
    expect(sanitizeProjectName("/home/user/project/")).toBe("project");
  });
});

describe("formatTimestamp", () => {
  it("converts ISO 8601 to compact format", () => {
    expect(formatTimestamp("2026-03-26T14:30:00Z")).toBe("20260326T143000Z");
  });

  it("handles midnight correctly", () => {
    expect(formatTimestamp("2026-01-01T00:00:00Z")).toBe("20260101T000000Z");
  });

  it("throws on invalid timestamp", () => {
    expect(() => formatTimestamp("not-a-date")).toThrow("Invalid timestamp");
  });
});

describe("buildR2KeyPrefix", () => {
  it("produces correct key for normal inputs", () => {
    const result = buildR2KeyPrefix(
      "testowner",
      "/Users/dev/acme-api",
      "/Users/dev/acme-api",
      "abc123",
      "2026-03-26T14:30:00Z",
    );
    expect(result).toBe("testowner/acme-api/20260326T143000Z_abc123/");
  });

  it("falls back to cwd when projectDir is empty", () => {
    const result = buildR2KeyPrefix(
      "testowner",
      "",
      "/Users/dev/fallback-project",
      "sess1",
      "2026-01-15T08:00:00Z",
    );
    expect(result).toBe("testowner/fallback-project/20260115T080000Z_sess1/");
  });

  it("falls back to 'unknown' when both projectDir and cwd are empty", () => {
    const result = buildR2KeyPrefix("testowner", "", "", "sess2", "2026-06-01T12:00:00Z");
    expect(result).toBe("testowner/unknown/20260601T120000Z_sess2/");
  });

  it("sanitizes special characters in project name", () => {
    const result = buildR2KeyPrefix(
      "testowner",
      "/home/user/My Cool Project!",
      "/home/user",
      "xyz",
      "2026-12-31T23:59:59Z",
    );
    expect(result).toBe("testowner/my-cool-project/20261231T235959Z_xyz/");
  });
});
